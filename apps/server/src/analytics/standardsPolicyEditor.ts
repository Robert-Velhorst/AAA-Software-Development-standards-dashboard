import type Database from 'better-sqlite3';
import {
  type RepoTelemetryInput,
  type StandardCatalog,
  loadDefaultStandardsCatalog,
  parseStandardsCatalogYaml,
} from '@aaa/schema';
import { evaluateRepoCompliance } from '../eval/engine.js';

export interface PolicyWhatIfDiffRow {
  slug: string;
  currentScore: number;
  projectedScore: number;
  scoreDelta: number;
  currentTier: string;
  projectedTier: string;
}

export function getActivePolicyCatalog(db: Database.Database): {
  versionLabel: string;
  rulesYaml: string | null;
  catalog: StandardCatalog;
} {
  const row = db
    .prepare('SELECT version_label, rules_yaml FROM policy_revisions ORDER BY id DESC LIMIT 1')
    .get() as { version_label: string; rules_yaml: string } | undefined;
  if (!row) {
    return {
      versionLabel: 'default-v1.0',
      rulesYaml: null,
      catalog: loadDefaultStandardsCatalog(),
    };
  }
  return {
    versionLabel: row.version_label,
    rulesYaml: row.rules_yaml,
    catalog: parseStandardsCatalogYaml(row.rules_yaml),
  };
}

export function dryRunPolicyYaml(db: Database.Database, yamlText: string): {
  catalog: StandardCatalog;
  whatIfDiff: PolicyWhatIfDiffRow[];
} {
  const catalog = parseStandardsCatalogYaml(yamlText);
  const repos = db
    .prepare(
      `SELECT r.id, r.slug, r.display_name, r.visibility, r.repo_category, r.default_branch, r.expected_hosting,
              COALESCE(r.latest_score, 0) AS latest_score, r.latest_tier,
              rs.ci_pass_rate_20, rs.open_advisories_critical, rs.open_advisories_high,
              rs.open_advisories_medium, rs.open_advisories_low, rs.spdx_license,
              rs.branch_protected, rs.unlabeled_roadmap_issues, rs.has_vercel_drift, rs.worktree_state,
              r.branches_count, r.open_prs_count, r.has_semver_release
       FROM repositories r
       LEFT JOIN repo_snapshots rs ON rs.id = (
         SELECT id FROM repo_snapshots s2 WHERE s2.repo_id = r.id ORDER BY s2.captured_at DESC, s2.id DESC LIMIT 1
       )
       WHERE r.enabled = 1
       ORDER BY r.slug ASC`,
    )
    .all() as Array<{
    id: number;
    slug: string;
    display_name: string;
    visibility: RepoTelemetryInput['visibility'];
    repo_category: RepoTelemetryInput['repoCategory'];
    default_branch: string;
    expected_hosting: RepoTelemetryInput['expectedHosting'];
    latest_score: number;
    latest_tier: string;
    ci_pass_rate_20: number | null;
    open_advisories_critical: number | null;
    open_advisories_high: number | null;
    open_advisories_medium: number | null;
    open_advisories_low: number | null;
    spdx_license: string | null;
    branch_protected: RepoTelemetryInput['branchProtected'] | null;
    unlabeled_roadmap_issues: number | null;
    has_vercel_drift: number | null;
    worktree_state: RepoTelemetryInput['worktreeState'] | null;
    branches_count: number;
    open_prs_count: number;
    has_semver_release: number;
  }>;

  const whatIfDiff: PolicyWhatIfDiffRow[] = [];
  for (const row of repos) {
    const telemetry: RepoTelemetryInput = {
      slug: row.slug,
      displayName: row.display_name,
      visibility: row.visibility,
      repoCategory: row.repo_category,
      defaultBranch: row.default_branch,
      expectedHosting: row.expected_hosting,
      languages: ['typescript'],
      hasWorkflows: row.ci_pass_rate_20 !== null || row.repo_category !== 'spec',
      workflowCount: row.repo_category === 'spec' ? 0 : 2,
      ciPassRate20: row.ci_pass_rate_20,
      ciFailureStreak: 0,
      openAdvisoriesCritical: row.open_advisories_critical ?? 0,
      openAdvisoriesHigh: row.open_advisories_high ?? 0,
      openAdvisoriesMedium: row.open_advisories_medium ?? 0,
      openAdvisoriesLow: row.open_advisories_low ?? 0,
      spdxLicense: row.spdx_license,
      hasSecurityMd: true,
      hasContributingMd: true,
      hasCodeOfConductMd: true,
      hasMasterPlanMd: true,
      hasFeaturesMd: true,
      hasTestResultsMd: true,
      testResultsMatchesHead: true,
      readmeBytes: 1200,
      branchProtected: row.branch_protected ?? 'protected',
      hasDeploymentTargetMd: row.expected_hosting === 'hetzner',
      hasVercelDrift: Boolean(row.has_vercel_drift),
      hasNonRootDockerfile: true,
      unlabeledRoadmapIssues: row.unlabeled_roadmap_issues ?? 0,
      roadmapStagesCompleted: 6,
      hasAgentConfigs: false,
      agentConfigIssues: [],
      eolStatus: 'pass',
      licenseConflictCount: 0,
      worktreeState: row.worktree_state ?? 'clean',
      branchesCount: row.branches_count,
      openPrsCount: row.open_prs_count,
      hasSemverRelease: Boolean(row.has_semver_release),
    };
    const projected = evaluateRepoCompliance(telemetry, catalog);
    whatIfDiff.push({
      slug: row.slug,
      currentScore: row.latest_score,
      projectedScore: projected.overallScore,
      scoreDelta: projected.overallScore - row.latest_score,
      currentTier: row.latest_tier,
      projectedTier: projected.tier,
    });
  }

  return { catalog, whatIfDiff };
}

export function publishPolicyRevision(
  db: Database.Database,
  versionLabel: string,
  yamlText: string,
  actor: string,
): { id: number; versionLabel: string; ruleCount: number } {
  const catalog = parseStandardsCatalogYaml(yamlText);
  const res = db
    .prepare(
      `INSERT INTO policy_revisions (version_label, rules_yaml, published_by)
       VALUES (?, ?, ?)`,
    )
    .run(versionLabel, yamlText, actor);

  db.prepare(
    `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
     VALUES (?, 'policy_publish', NULL, 'ok', ?)`,
  ).run(actor, `version=${versionLabel} rules=${catalog.rules.length}`);

  return {
    id: Number(res.lastInsertRowid),
    versionLabel,
    ruleCount: catalog.rules.length,
  };
}
