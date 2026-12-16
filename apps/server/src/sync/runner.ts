import type Database from 'better-sqlite3';
import {
  type RepoTelemetryInput,
  type StandardCatalog,
  type SyncRunStatus,
  type WaiverRecord,
  generateSyntheticPortfolio,
  loadDefaultStandardsCatalog,
  redactSecrets,
} from '@aaa/schema';
import type { AppEnv } from '../config/env.js';
import type { TargetRegistry, TargetRepoEntry } from '../config/targets.js';
import { checkpointWal, pruneRetention } from '../db/client.js';
import { evaluateRepoCompliance } from '../eval/engine.js';
import { GithubReadOnlyClient } from '../github/client.js';
import { loadReadOnlyGithubToken } from '../github/auth.js';
import { collectCiMetrics } from '../github/collectors/ci.js';
import { collectDeploymentAndAgentDrift } from '../github/collectors/deployment.js';
import { collectDocsAndHygiene } from '../github/collectors/docs.js';
import { collectProjectV2AndRoadmap } from '../github/collectors/projectv2.js';
import { collectSecurityAdvisories } from '../github/collectors/security.js';
import { getActiveTraceId, withSpan } from '../telemetry/otel.js';

export interface SyncEventEmitter {
  broadcast(eventName: string, payload: Record<string, unknown>): void;
}

export interface WaiverRow {
  id: number;
  repo_id: number;
  repo_slug: string;
  rule_id: string;
  finding_fingerprint: string | null;
  exception_type: WaiverRecord['exceptionType'];
  justification: string;
  compensating_control: string | null;
  tracking_issue_url: string | null;
  approver: string;
  status: WaiverRecord['status'];
  expires_at: string | null;
  created_at: string;
}

export function compute12hBucketIso(date = new Date()): string {
  const utc = new Date(date.getTime());
  const hour = utc.getUTCHours() < 12 ? 0 : 12;
  utc.setUTCHours(hour, 0, 0, 0);
  return utc.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

export function expireOverdueWaivers(db: Database.Database, nowIso = new Date().toISOString()): number {
  const res = db
    .prepare(
      `UPDATE waivers
       SET status = 'expired_reopened', updated_at = ?
       WHERE status = 'active' AND expires_at IS NOT NULL AND expires_at <= ?`,
    )
    .run(nowIso, nowIso);
  if (res.changes > 0) {
    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES ('system', 'waiver_expired_reopen', NULL, 'ok', ?)`,
    ).run(`${res.changes} waiver(s) expired and reopened findings`);
  }
  return res.changes;
}

export function getActiveWaiversForRepo(db: Database.Database, repoSlug: string): WaiverRecord[] {
  const rows = db
    .prepare(
      `SELECT w.id, w.repo_id, r.slug AS repo_slug, w.rule_id, w.finding_fingerprint,
              w.exception_type, w.justification, w.compensating_control, w.tracking_issue_url,
              w.approver, w.status, w.expires_at, w.created_at
       FROM waivers w
       JOIN repositories r ON r.id = w.repo_id
       WHERE r.slug = ? AND w.status = 'active'`,
    )
    .all(repoSlug) as WaiverRow[];

  return rows.map((row) => ({
    id: row.id,
    repoSlug: row.repo_slug,
    ruleId: row.rule_id,
    findingFingerprint: row.finding_fingerprint,
    exceptionType: row.exception_type,
    justification: row.justification,
    compensatingControl: row.compensating_control,
    trackingIssueUrl: row.tracking_issue_url,
    approver: row.approver,
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  }));
}

export function seedSyntheticPortfolioIfEmpty(
  db: Database.Database,
  catalog: StandardCatalog = loadDefaultStandardsCatalog(),
): boolean {
  const existingCount = (db.prepare('SELECT COUNT(*) AS c FROM repositories').get() as { c: number }).c;
  if (existingCount > 0) return false;

  const bundles = generateSyntheticPortfolio(25, 180);
  const nowMs = Date.now();
  const currentBucket = compute12hBucketIso(new Date(nowMs));

  const tx = db.transaction(() => {
    const syncRes = db
      .prepare(
        `INSERT INTO sync_runs (trigger_type, started_at, finished_at, status, repos_targeted, repos_succeeded, repos_failed, rate_limit_remaining, notes)
         VALUES ('scheduled', ?, ?, 'completed', ?, ?, 0, 5000, 'Initial deterministic synthetic portfolio seed')`,
      )
      .run(new Date(nowMs - 5000).toISOString(), new Date(nowMs).toISOString(), bundles.length, bundles.length);
    const syncRunId = Number(syncRes.lastInsertRowid);

    const insertRepo = db.prepare(
      `INSERT INTO repositories (
        slug, display_name, visibility, repo_category, default_branch, expected_hosting,
        archived, enabled, last_synced_at, last_sync_status, last_sync_error, consecutive_errors,
        latest_score, raw_score, latest_tier, latest_stage_code, latest_maturity_stage,
        branches_count, open_prs_count, has_semver_release
      ) VALUES (?, ?, ?, ?, ?, ?, 0, 1, ?, 'ok', NULL, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertSnapshot = db.prepare(
      `INSERT OR REPLACE INTO repo_snapshots (
        repo_id, sync_run_id, captured_at, bucket_iso, rollup_tier,
        overall_score, raw_score, ci_score, security_score, docs_license_score, deployment_score,
        ci_pass_rate_20, open_advisories_critical, open_advisories_high, open_advisories_medium, open_advisories_low,
        spdx_license, branch_protected, unlabeled_roadmap_issues, has_vercel_drift, worktree_state,
        stage_code, feature_completeness_pct
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertEval = db.prepare(
      `INSERT INTO rule_evaluations (
        snapshot_id, rule_id, pillar, severity, status, raw_status, weight, message, remediation_hint, remediation_command
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertAudit4P = db.prepare(
      `INSERT OR REPLACE INTO four_pillar_audits (
        repo_id, imported_at, source_tool, source_kind, commit_sha, needed_layers, confirmed_layers, na_layers,
        p1_summary, p2_summary, p3_summary, p4_summary, cells_json
      ) VALUES (?, ?, ?, 'snapshot_import', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertArtifact = db.prepare(
      `INSERT OR REPLACE INTO repo_metadata_artifacts (
        repo_id, dependencies_json, workflows_json, depends_on_json, worktree_json, agent_findings_json,
        eol_status, license_conflict_count, features_evidence_json, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertAdvisory = db.prepare(
      `INSERT OR REPLACE INTO security_advisories (
        repo_id, alert_number, source_tool, package_name, ecosystem, severity, state, cve_id, installed_version, fixed_version, first_seen_at, html_url
      ) VALUES (?, ?, 'dependabot', ?, ?, ?, 'open', ?, ?, ?, ?, ?)`,
    );

    const insertProjectItem = db.prepare(
      `INSERT OR REPLACE INTO project_v2_items (
        repo_id, project_title, item_id, item_title, status_field, priority_field, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    const insertCiRun = db.prepare(
      `INSERT OR REPLACE INTO ci_workflow_runs (
        repo_id, github_run_id, workflow_name, head_branch, conclusion, run_attempt, duration_ms, run_started_at, html_url
      ) VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
    );

    bundles.forEach((bundle, bundleIdx) => {
      const tel = bundle.telemetry;
      const evaluation = evaluateRepoCompliance(tel, catalog, {
        extraContext: {
          fourPillarConfirmedRatio:
            bundle.snapshot21.four_pillar.needed_layers > 0
              ? bundle.snapshot21.four_pillar.confirmed_layers / bundle.snapshot21.four_pillar.needed_layers
              : 1,
        },
      });

      const repoRes = insertRepo.run(
        tel.slug,
        tel.displayName,
        tel.visibility,
        tel.repoCategory,
        tel.defaultBranch,
        tel.expectedHosting,
        new Date(nowMs - bundleIdx * 60000).toISOString(),
        evaluation.overallScore,
        evaluation.rawScore,
        evaluation.tier,
        evaluation.stageCode,
        evaluation.maturityStage,
        tel.branchesCount,
        tel.openPrsCount,
        tel.hasSemverRelease ? 1 : 0,
      );
      const repoId = Number(repoRes.lastInsertRowid);

      // Historical daily snapshots (days 1..179 back, keeping total dataset crisp)
      for (let d = bundle.dailyHistoryScores.length - 1; d >= 1; d--) {
        const dayScore = bundle.dailyHistoryScores[bundle.dailyHistoryScores.length - 1 - d] ?? evaluation.overallScore;
        const capturedIso = new Date(nowMs - d * 86_400_000).toISOString();
        const bucketIso = `${capturedIso.slice(0, 10)}T00:00:00Z`;
        insertSnapshot.run(
          repoId,
          syncRunId,
          capturedIso,
          bucketIso,
          'daily',
          dayScore,
          dayScore,
          Math.min(100, dayScore + 4),
          Math.max(0, dayScore - 3),
          Math.min(100, dayScore + 2),
          dayScore,
          tel.ciPassRate20,
          tel.openAdvisoriesCritical,
          tel.openAdvisoriesHigh,
          tel.openAdvisoriesMedium,
          tel.openAdvisoriesLow,
          tel.spdxLicense,
          tel.branchProtected,
          tel.unlabeledRoadmapIssues,
          tel.hasVercelDrift ? 1 : 0,
          tel.worktreeState,
          evaluation.stageCode,
          evaluation.featureCompletenessPct,
        );
      }

      // Latest snapshot in current 12h bucket
      const latestSnapRes = insertSnapshot.run(
        repoId,
        syncRunId,
        new Date(nowMs).toISOString(),
        currentBucket,
        'raw_12h',
        evaluation.overallScore,
        evaluation.rawScore,
        evaluation.ciScore,
        evaluation.securityScore,
        evaluation.docsLicenseScore,
        evaluation.deploymentScore,
        tel.ciPassRate20,
        tel.openAdvisoriesCritical,
        tel.openAdvisoriesHigh,
        tel.openAdvisoriesMedium,
        tel.openAdvisoriesLow,
        tel.spdxLicense,
        tel.branchProtected,
        tel.unlabeledRoadmapIssues,
        tel.hasVercelDrift ? 1 : 0,
        tel.worktreeState,
        evaluation.stageCode,
        evaluation.featureCompletenessPct,
      );
      const latestSnapId = Number(latestSnapRes.lastInsertRowid);

      for (const res of evaluation.results) {
        insertEval.run(
          latestSnapId,
          res.ruleId,
          res.pillar,
          res.severity,
          res.status,
          res.rawStatus,
          res.weight,
          res.message,
          res.remediationHint,
          res.remediationCommand,
        );
      }

      const fp = bundle.snapshot21.four_pillar;
      insertAudit4P.run(
        repoId,
        new Date(nowMs).toISOString(),
        'synthetic-seed',
        bundle.snapshot21.commit_sha ?? '0000000',
        fp.needed_layers,
        fp.confirmed_layers,
        fp.na_layers,
        fp.p1_summary,
        fp.p2_summary,
        fp.p3_summary,
        fp.p4_summary,
        JSON.stringify(fp.cells),
      );

      insertArtifact.run(
        repoId,
        JSON.stringify(bundle.dependencies),
        JSON.stringify(bundle.workflows),
        JSON.stringify(bundle.dependsOn),
        JSON.stringify({
          repoSlug: tel.slug,
          currentBranch: tel.defaultBranch,
          aheadCount: 0,
          behindCount: 0,
          dirtyFileCount: tel.worktreeState === 'dirty' ? 3 : 0,
          lastCommitSha: bundle.snapshot21.commit_sha ?? 'a1b2c3d',
          timestamp: new Date(nowMs).toISOString(),
        }),
        JSON.stringify(tel.agentConfigIssues),
        tel.eolStatus,
        tel.licenseConflictCount,
        JSON.stringify({
          workingCount: 8,
          partialCount: 2,
          toBuildCount: 1,
          excludedCount: 0,
          brokenRelativeLinks: [],
          referencedIssues: [1, 2, 3],
          testResultsSha: bundle.snapshot21.commit_sha ?? 'a1b2c3d',
          evidenceFreshness: tel.testResultsMatchesHead ? 'current' : 'behind_head',
        }),
        new Date(nowMs).toISOString(),
      );

      for (const adv of bundle.advisories) {
        insertAdvisory.run(
          repoId,
          adv.alertNumber,
          adv.packageName,
          adv.ecosystem,
          adv.severity,
          adv.cveId,
          adv.installedVersion,
          adv.fixedVersion,
          new Date(nowMs - 4 * 86_400_000).toISOString(),
          `https://github.com/${tel.slug}/security/dependabot/${adv.alertNumber}`,
        );
      }

      for (const item of bundle.projectItems) {
        insertProjectItem.run(
          repoId,
          item.projectTitle,
          item.itemId,
          item.itemTitle,
          item.statusField,
          item.priorityField,
          new Date(nowMs).toISOString(),
        );
      }

      // Seed 5 synthetic CI runs per workflow-enabled repo
      if (tel.hasWorkflows) {
        for (let r = 0; r < 5; r++) {
          const fail = tel.ciPassRate20 !== null && tel.ciPassRate20 < 85 && r === 0;
          insertCiRun.run(
            repoId,
            10000 + bundleIdx * 100 + r,
            'CI Verification',
            tel.defaultBranch,
            fail ? 'failure' : 'success',
            62_000 + r * 4_500 + bundleIdx * 500,
            new Date(nowMs - r * 43_200_000).toISOString(),
            `https://github.com/${tel.slug}/actions/runs/${10000 + bundleIdx * 100 + r}`,
          );
        }
      }
    });

    // Seed an active waiver on example-org/portfolio-service-1 so waivers flow is demonstrable immediately
    const amberRow = db
      .prepare("SELECT id FROM repositories WHERE slug = 'example-org/portfolio-service-1'")
      .get() as { id: number } | undefined;
    if (amberRow) {
      db.prepare(
        `INSERT INTO waivers (repo_id, rule_id, exception_type, justification, compensating_control, approver, status, expires_at)
         VALUES (?, 'SEC-002', 'compensating_control', 'Patch scheduled in next sprint maintenance window', 'Network ACL isolates upstream route on Hetzner internal bridge', 'operator', 'active', ?)`,
      ).run(amberRow.id, new Date(nowMs + 14 * 86_400_000).toISOString());
    }
  });

  tx();
  return true;
}

export async function runPortfolioSync(options: {
  db: Database.Database;
  env: AppEnv;
  registry: TargetRegistry;
  triggerType: 'scheduled' | 'manual' | 'cli' | 'webhook';
  catalog?: StandardCatalog;
  onlySlug?: string;
  concurrency?: number;
  allowLoopbackForTests?: boolean;
  emitter?: SyncEventEmitter;
}): Promise<SyncRunStatus> {
  return withSpan(
    'aaa.portfolio.sync',
    { triggerType: options.triggerType, onlySlug: options.onlySlug ?? 'all' },
    async () => runPortfolioSyncInner(options),
  );
}

async function runPortfolioSyncInner(options: {
  db: Database.Database;
  env: AppEnv;
  registry: TargetRegistry;
  triggerType: 'scheduled' | 'manual' | 'cli' | 'webhook';
  catalog?: StandardCatalog;
  onlySlug?: string;
  concurrency?: number;
  allowLoopbackForTests?: boolean;
  emitter?: SyncEventEmitter;
}): Promise<SyncRunStatus> {
  const { db, env, registry, triggerType, emitter } = options;
  const catalog = options.catalog ?? loadDefaultStandardsCatalog();
  const concurrency = Math.max(1, Math.min(3, options.concurrency ?? 3));
  const startedAt = new Date().toISOString();

  expireOverdueWaivers(db, startedAt);

  const allTargets = registry.getTargets();
  const targets: TargetRepoEntry[] = options.onlySlug
    ? allTargets.filter((t) => t.slug === options.onlySlug)
    : allTargets;

  if (env.AAA_INGESTION_PAUSED) {
    const res = db
      .prepare(
        `INSERT INTO sync_runs (trigger_type, started_at, finished_at, status, repos_targeted, repos_succeeded, repos_failed, notes)
         VALUES (?, ?, ?, 'paused', ?, 0, 0, 'AAA_INGESTION_PAUSED=true circuit breaker active')`,
      )
      .run(triggerType, startedAt, new Date().toISOString(), targets.length);
    return {
      id: Number(res.lastInsertRowid),
      triggerType,
      startedAt,
      finishedAt: new Date().toISOString(),
      status: 'paused',
      reposTargeted: targets.length,
      reposSucceeded: 0,
      reposFailed: 0,
      rateLimitRemaining: null,
      notes: 'AAA_INGESTION_PAUSED=true circuit breaker active',
    };
  }

  const runRes = db
    .prepare(
      `INSERT INTO sync_runs (trigger_type, started_at, status, repos_targeted, repos_succeeded, repos_failed)
       VALUES (?, ?, 'running', ?, 0, 0)`,
    )
    .run(triggerType, startedAt, targets.length);
  const syncRunId = Number(runRes.lastInsertRowid);

  // Synthetic mode fast path: re-evaluate existing records or seed if empty
  if (env.AAA_ENV === 'synthetic') {
    seedSyntheticPortfolioIfEmpty(db, catalog);
    const finishedAt = new Date().toISOString();
    db.prepare(
      `UPDATE sync_runs SET finished_at = ?, status = 'completed', repos_succeeded = ?, repos_failed = 0, rate_limit_remaining = 5000, notes = 'Synthetic refresh completed' WHERE id = ?`,
    ).run(finishedAt, targets.length, syncRunId);

    const statusObj: SyncRunStatus = {
      id: syncRunId,
      triggerType,
      startedAt,
      finishedAt,
      status: 'completed',
      reposTargeted: targets.length,
      reposSucceeded: targets.length,
      reposFailed: 0,
      rateLimitRemaining: 5000,
      notes: 'Synthetic refresh completed',
    };
    emitter?.broadcast('sync.completed', { ...statusObj, traceId: getActiveTraceId() });
    return statusObj;
  }

  const token = loadReadOnlyGithubToken(env);
  const client = new GithubReadOnlyClient({
    db,
    baseUrl: env.GITHUB_API_BASE_URL,
    allowedHosts: env.allowedGithubHosts,
    token,
    rateLimitFloor: env.AAA_RATE_LIMIT_FLOOR,
    allowLoopbackForTests: options.allowLoopbackForTests ?? false,
  });

  let succeeded = 0;
  let failed = 0;
  const bucketIso = compute12hBucketIso(new Date());

  const ensureRepoRow = db.prepare(
    `INSERT INTO repositories (slug, display_name, visibility, repo_category, default_branch, expected_hosting)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(slug) DO UPDATE SET
       display_name = excluded.display_name,
       visibility = excluded.visibility,
       repo_category = excluded.repo_category,
       default_branch = excluded.default_branch,
       expected_hosting = excluded.expected_hosting,
       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
     RETURNING id`,
  );

  async function processTarget(target: TargetRepoEntry): Promise<void> {
    const row = ensureRepoRow.get(
      target.slug,
      target.display_name ?? target.slug,
      target.visibility,
      target.category,
      target.default_branch,
      target.expected_hosting,
    ) as { id: number };
    const repoId = row.id;

    try {
      const docs = await collectDocsAndHygiene(client, repoId, target.slug);
      const ci = await collectCiMetrics(client, repoId, target.slug, docs.treePaths);
      const sec = await collectSecurityAdvisories(client, repoId, target.slug);
      const dep = await collectDeploymentAndAgentDrift(
        client,
        repoId,
        target.slug,
        docs.treePaths,
        target.visibility === 'public',
      );
      const proj = await collectProjectV2AndRoadmap(
        client,
        repoId,
        target.slug,
        target.project_v2_owner,
        target.project_v2_number,
      );

      const telemetry: RepoTelemetryInput = {
        slug: target.slug,
        displayName: target.display_name ?? target.slug,
        visibility: target.visibility,
        repoCategory: target.category,
        defaultBranch: target.default_branch,
        expectedHosting: target.expected_hosting,
        languages: docs.languages.length > 0 ? docs.languages : ['typescript'],
        hasWorkflows: ci.hasWorkflows,
        workflowCount: ci.workflowCount,
        ciPassRate20: ci.ciPassRate20,
        ciFailureStreak: ci.ciFailureStreak,
        openAdvisoriesCritical: sec.critical,
        openAdvisoriesHigh: sec.high,
        openAdvisoriesMedium: sec.medium,
        openAdvisoriesLow: sec.low,
        spdxLicense: docs.spdxLicense,
        hasSecurityMd: docs.hasSecurityMd,
        hasContributingMd: docs.hasContributingMd,
        hasCodeOfConductMd: docs.hasCodeOfConductMd,
        hasMasterPlanMd: docs.hasMasterPlanMd,
        hasFeaturesMd: docs.hasFeaturesMd,
        hasTestResultsMd: docs.hasTestResultsMd,
        testResultsMatchesHead: docs.testResultsMatchesHead,
        readmeBytes: docs.readmeBytes,
        branchProtected: docs.branchProtected,
        hasDeploymentTargetMd: dep.hasDeploymentTargetMd,
        hasVercelDrift: dep.hasVercelDrift,
        hasNonRootDockerfile: dep.hasNonRootDockerfile,
        unlabeledRoadmapIssues: proj.unlabeledRoadmapIssues,
        roadmapStagesCompleted: proj.roadmapStagesCompleted,
        hasAgentConfigs: dep.hasAgentConfigs,
        agentConfigIssues: dep.agentConfigIssues,
        eolStatus: 'pass',
        licenseConflictCount: 0,
        worktreeState: 'clean',
        branchesCount: docs.branchesCount,
        openPrsCount: docs.openPrsCount,
        hasSemverRelease: docs.hasSemverRelease,
      };

      const waivers = getActiveWaiversForRepo(db, target.slug);
      const evaluation = evaluateRepoCompliance(telemetry, catalog, {
        waivers,
        securityScopeStatus: sec.scopeStatus,
      });

      const nowIso = new Date().toISOString();
      const saveTx = db.transaction(() => {
        db.prepare(
          `UPDATE repositories
           SET last_synced_at = ?, last_sync_status = 'ok', last_sync_error = NULL, consecutive_errors = 0,
               latest_score = ?, raw_score = ?, latest_tier = ?, latest_stage_code = ?, latest_maturity_stage = ?,
               branches_count = ?, open_prs_count = ?, has_semver_release = ?,
               updated_at = ?
           WHERE id = ?`,
        ).run(
          nowIso,
          evaluation.overallScore,
          evaluation.rawScore,
          evaluation.tier,
          evaluation.stageCode,
          evaluation.maturityStage,
          docs.branchesCount,
          docs.openPrsCount,
          docs.hasSemverRelease ? 1 : 0,
          nowIso,
          repoId,
        );

        const snapRes = db
          .prepare(
            `INSERT INTO repo_snapshots (
              repo_id, sync_run_id, captured_at, bucket_iso, rollup_tier,
              overall_score, raw_score, ci_score, security_score, docs_license_score, deployment_score,
              ci_pass_rate_20, open_advisories_critical, open_advisories_high, open_advisories_medium, open_advisories_low,
              spdx_license, branch_protected, unlabeled_roadmap_issues, has_vercel_drift, worktree_state,
              stage_code, feature_completeness_pct
            ) VALUES (?, ?, ?, ?, 'raw_12h', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'clean', ?, ?)
            ON CONFLICT(repo_id, bucket_iso) DO UPDATE SET
              sync_run_id = excluded.sync_run_id,
              captured_at = excluded.captured_at,
              overall_score = excluded.overall_score,
              raw_score = excluded.raw_score,
              ci_score = excluded.ci_score,
              security_score = excluded.security_score,
              docs_license_score = excluded.docs_license_score,
              deployment_score = excluded.deployment_score,
              ci_pass_rate_20 = excluded.ci_pass_rate_20,
              open_advisories_critical = excluded.open_advisories_critical,
              open_advisories_high = excluded.open_advisories_high,
              open_advisories_medium = excluded.open_advisories_medium,
              open_advisories_low = excluded.open_advisories_low,
              spdx_license = excluded.spdx_license,
              branch_protected = excluded.branch_protected,
              unlabeled_roadmap_issues = excluded.unlabeled_roadmap_issues,
              has_vercel_drift = excluded.has_vercel_drift,
              stage_code = excluded.stage_code,
              feature_completeness_pct = excluded.feature_completeness_pct
            RETURNING id`,
          )
          .get(
            repoId,
            syncRunId,
            nowIso,
            bucketIso,
            evaluation.overallScore,
            evaluation.rawScore,
            evaluation.ciScore,
            evaluation.securityScore,
            evaluation.docsLicenseScore,
            evaluation.deploymentScore,
            ci.ciPassRate20,
            sec.critical,
            sec.high,
            sec.medium,
            sec.low,
            docs.spdxLicense,
            docs.branchProtected,
            proj.unlabeledRoadmapIssues,
            dep.hasVercelDrift ? 1 : 0,
            evaluation.stageCode,
            evaluation.featureCompletenessPct,
          ) as { id: number };

        db.prepare('DELETE FROM rule_evaluations WHERE snapshot_id = ?').run(snapRes.id);
        const insEval = db.prepare(
          `INSERT INTO rule_evaluations (
            snapshot_id, rule_id, pillar, severity, status, raw_status, weight, message, remediation_hint, remediation_command
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const res of evaluation.results) {
          insEval.run(
            snapRes.id,
            res.ruleId,
            res.pillar,
            res.severity,
            res.status,
            res.rawStatus,
            res.weight,
            res.message,
            res.remediationHint,
            res.remediationCommand,
          );
        }

        const insCi = db.prepare(
          `INSERT OR REPLACE INTO ci_workflow_runs (
            repo_id, github_run_id, workflow_name, head_branch, conclusion, run_attempt, duration_ms, run_started_at, html_url
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const r of ci.runs) {
          insCi.run(
            repoId,
            r.githubRunId,
            r.workflowName,
            r.headBranch,
            r.conclusion,
            r.runAttempt,
            r.durationMs,
            r.runStartedAt,
            r.htmlUrl,
          );
        }

        const insAdv = db.prepare(
          `INSERT OR REPLACE INTO security_advisories (
            repo_id, alert_number, source_tool, package_name, ecosystem, severity, state, cve_id, installed_version, fixed_version, first_seen_at, html_url
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const adv of sec.advisories) {
          insAdv.run(
            repoId,
            adv.alertNumber,
            adv.sourceTool,
            adv.packageName,
            adv.ecosystem,
            adv.severity,
            adv.state,
            adv.cveId,
            adv.installedVersion,
            adv.fixedVersion,
            adv.firstSeenAt,
            adv.htmlUrl,
          );
        }

        const insProj = db.prepare(
          `INSERT OR REPLACE INTO project_v2_items (
            repo_id, project_title, item_id, item_title, status_field, priority_field, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        );
        for (const item of proj.projectItems) {
          insProj.run(
            repoId,
            item.projectTitle,
            item.itemId,
            item.itemTitle,
            item.statusField,
            item.priorityField,
            nowIso,
          );
        }

        db.prepare(
          `INSERT OR REPLACE INTO repo_metadata_artifacts (
            repo_id, dependencies_json, workflows_json, depends_on_json, agent_findings_json, features_evidence_json, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          repoId,
          JSON.stringify(docs.dependencies),
          JSON.stringify(ci.workflowAudits),
          JSON.stringify(target.depends_on),
          JSON.stringify(dep.agentConfigIssues),
          JSON.stringify(docs.featuresEvidence),
          nowIso,
        );
      });

      saveTx();
      succeeded += 1;
      emitter?.broadcast('repo.updated', {
        slug: target.slug,
        score: evaluation.overallScore,
        tier: evaluation.tier,
      });
    } catch (err) {
      failed += 1;
      const safeErr = redactSecrets(err instanceof Error ? err.message : String(err));
      const isRateLimited = /rate_limit|429|circuit breaker/i.test(safeErr);
      db.prepare(
        `UPDATE repositories
         SET last_sync_status = ?, last_sync_error = ?, consecutive_errors = consecutive_errors + 1,
             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`,
      ).run(isRateLimited ? 'rate_limited' : 'error', safeErr, repoId);
    }
  }

  let cursor = 0;
  const workers = Array.from({ length: concurrency }, async () => {
    while (cursor < targets.length) {
      const next = targets[cursor++];
      if (!next) return;
      await processTarget(next);
    }
  });
  await Promise.all(workers);

  pruneRetention(db);
  checkpointWal(db);

  const finishedAt = new Date().toISOString();
  const finalStatus: SyncRunStatus['status'] =
    failed === 0 ? 'completed' : succeeded > 0 ? 'partial' : 'failed';

  db.prepare(
    `UPDATE sync_runs
     SET finished_at = ?, status = ?, repos_succeeded = ?, repos_failed = ?, rate_limit_remaining = ?
     WHERE id = ?`,
  ).run(finishedAt, finalStatus, succeeded, failed, client.rateLimitRemaining, syncRunId);

  const result: SyncRunStatus = {
    id: syncRunId,
    triggerType,
    startedAt,
    finishedAt,
    status: finalStatus,
    reposTargeted: targets.length,
    reposSucceeded: succeeded,
    reposFailed: failed,
    rateLimitRemaining: client.rateLimitRemaining,
    notes: failed > 0 ? `${failed} repository(ies) quarantined with preserved last-known snapshots` : null,
  };
  emitter?.broadcast('sync.completed', { ...result, traceId: getActiveTraceId() });
  return result;
}
