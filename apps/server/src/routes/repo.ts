import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { computeRepoRegressionDiff } from '../analytics/regressionDiff.js';
import type { AppEnv } from '../config/env.js';
import type { TargetRegistry } from '../config/targets.js';
import type { SseHub } from '../events/sse.js';
import { runPortfolioSync } from '../sync/runner.js';

export function registerRepoRoutes(
  app: FastifyInstance,
  deps: {
    db: Database.Database;
    env: AppEnv;
    registry: TargetRegistry;
    sse: SseHub;
  },
): void {
  const { db, env, registry, sse } = deps;

  app.get('/api/v1/repos/:owner/:repo', { preHandler: app.requireOperator }, async (request, reply) => {
    const { owner, repo } = request.params as { owner: string; repo: string };
    const slug = `${owner}/${repo}`;

    const repoRow = db
      .prepare(
        `SELECT id, slug, display_name AS displayName, visibility, repo_category AS repoCategory,
                default_branch AS defaultBranch, expected_hosting AS expectedHosting,
                last_synced_at AS lastSyncedAt, last_sync_status AS lastSyncStatus, last_sync_error AS lastSyncError,
                consecutive_errors AS consecutiveErrors,
                COALESCE(latest_score, 0) AS latestScore, COALESCE(raw_score, 0) AS rawScore,
                latest_tier AS latestTier, latest_stage_code AS stageCode, latest_maturity_stage AS maturityStage,
                branches_count AS branchesCount, open_prs_count AS openPrsCount,
                has_semver_release AS hasSemverReleaseInt
         FROM repositories WHERE slug = ?`,
      )
      .get(slug) as (Record<string, unknown> & { id: number }) | undefined;

    if (!repoRow) {
      return reply.code(404).send({
        type: 'https://httpstatuses.com/404',
        title: 'Not Found',
        status: 404,
        detail: `Repository ${slug} is not in the tracked portfolio`,
      });
    }

    const latestSnap = db
      .prepare(
        `SELECT id, captured_at AS capturedAt, overall_score AS overallScore, raw_score AS rawScore,
                ci_score AS ciScore, security_score AS securityScore, docs_license_score AS docsLicenseScore,
                deployment_score AS deploymentScore, ci_pass_rate_20 AS ciPassRate20,
                open_advisories_critical AS openAdvisoriesCritical, open_advisories_high AS openAdvisoriesHigh,
                open_advisories_medium AS openAdvisoriesMedium, open_advisories_low AS openAdvisoriesLow,
                spdx_license AS spdxLicense, branch_protected AS branchProtected,
                unlabeled_roadmap_issues AS unlabeledRoadmapIssues,
                has_vercel_drift AS hasVercelDriftInt, worktree_state AS worktreeState,
                feature_completeness_pct AS featureCompletenessPct
         FROM repo_snapshots WHERE repo_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1`,
      )
      .get(repoRow.id) as (Record<string, unknown> & { id: number }) | undefined;

    const evaluations = latestSnap
      ? db
          .prepare(
            `SELECT rule_id AS ruleId, pillar, severity, status, raw_status AS rawStatus, weight, message,
                    remediation_hint AS remediationHint, remediation_command AS remediationCommand
             FROM rule_evaluations WHERE snapshot_id = ? ORDER BY severity ASC, rule_id ASC`,
          )
          .all(latestSnap.id)
      : [];

    const trend180d = db
      .prepare(
        `SELECT captured_at AS capturedAt, overall_score AS overallScore, ci_score AS ciScore,
                security_score AS securityScore, docs_license_score AS docsLicenseScore
         FROM repo_snapshots
         WHERE repo_id = ?
         ORDER BY captured_at ASC
         LIMIT 200`,
      )
      .all(repoRow.id);

    const fourPillar = db
      .prepare(
        `SELECT imported_at AS importedAt, source_tool AS sourceTool, source_kind AS sourceKind,
                commit_sha AS commitSha, needed_layers AS neededLayers, confirmed_layers AS confirmedLayers,
                na_layers AS naLayers, p1_summary AS p1Summary, p2_summary AS p2Summary,
                p3_summary AS p3Summary, p4_summary AS p4Summary, cells_json AS cellsJson
         FROM four_pillar_audits WHERE repo_id = ? ORDER BY imported_at DESC, id DESC LIMIT 1`,
      )
      .get(repoRow.id) as (Record<string, unknown> & { cellsJson: string }) | undefined;

    const advisories = db
      .prepare(
        `SELECT alert_number AS alertNumber, source_tool AS sourceTool, package_name AS packageName,
                ecosystem, severity, state, cve_id AS cveId, installed_version AS installedVersion,
                fixed_version AS fixedVersion, first_seen_at AS firstSeenAt, html_url AS htmlUrl
         FROM security_advisories WHERE repo_id = ? ORDER BY state ASC, severity ASC`,
      )
      .all(repoRow.id);

    const ciRuns = db
      .prepare(
        `SELECT github_run_id AS githubRunId, workflow_name AS workflowName, head_branch AS headBranch,
                conclusion, run_attempt AS runAttempt, duration_ms AS durationMs,
                run_started_at AS runStartedAt, html_url AS htmlUrl
         FROM ci_workflow_runs WHERE repo_id = ? ORDER BY run_started_at DESC LIMIT 20`,
      )
      .all(repoRow.id);

    const waivers = db
      .prepare(
        `SELECT id, rule_id AS ruleId, exception_type AS exceptionType, justification,
                compensating_control AS compensatingControl, tracking_issue_url AS trackingIssueUrl,
                approver, status, expires_at AS expiresAt, created_at AS createdAt
         FROM waivers WHERE repo_id = ? ORDER BY created_at DESC`,
      )
      .all(repoRow.id);

    const projectItems = db
      .prepare(
        `SELECT project_title AS projectTitle, item_id AS itemId, item_title AS itemTitle,
                status_field AS statusField, priority_field AS priorityField, updated_at AS updatedAt
         FROM project_v2_items WHERE repo_id = ?`,
      )
      .all(repoRow.id);

    const metadata = db
      .prepare(
        `SELECT dependencies_json, workflows_json, depends_on_json, worktree_json, agent_findings_json, features_evidence_json
         FROM repo_metadata_artifacts WHERE repo_id = ?`,
      )
      .get(repoRow.id) as
      | {
          dependencies_json: string;
          workflows_json: string;
          depends_on_json: string;
          worktree_json: string | null;
          agent_findings_json: string;
          features_evidence_json: string | null;
        }
      | undefined;

    const regressionDiff = computeRepoRegressionDiff(db, slug);

    return {
      repo: {
        ...repoRow,
        hasSemverRelease: Boolean(repoRow['hasSemverReleaseInt']),
      },
      latestSnapshot: latestSnap
        ? { ...latestSnap, hasVercelDrift: Boolean(latestSnap['hasVercelDriftInt']) }
        : null,
      evaluations,
      regressionDiff,
      trend180d,
      fourPillar: fourPillar
        ? {
            ...fourPillar,
            cells: JSON.parse(fourPillar.cellsJson) as Record<string, string>,
          }
        : null,
      advisories,
      ciRuns,
      waivers,
      projectItems,
      dependencies: metadata ? (JSON.parse(metadata.dependencies_json) as Record<string, string>) : {},
      workflowAudits: metadata ? (JSON.parse(metadata.workflows_json) as unknown[]) : [],
      dependsOn: metadata ? (JSON.parse(metadata.depends_on_json) as string[]) : [],
      worktreeParity: metadata?.worktree_json ? (JSON.parse(metadata.worktree_json) as unknown) : null,
      agentFindings: metadata ? (JSON.parse(metadata.agent_findings_json) as string[]) : [],
      featuresEvidence: metadata?.features_evidence_json
        ? (JSON.parse(metadata.features_evidence_json) as unknown)
        : null,
    };
  });

  app.post('/api/v1/repos/:owner/:repo/sync', { preHandler: app.requireOperator }, async (request) => {
    const { owner, repo } = request.params as { owner: string; repo: string };
    const slug = `${owner}/${repo}`;
    const run = await runPortfolioSync({
      db,
      env,
      registry,
      triggerType: 'manual',
      onlySlug: slug,
      emitter: sse,
      allowLoopbackForTests: env.AAA_ENV !== 'production',
    });
    return run;
  });
}
