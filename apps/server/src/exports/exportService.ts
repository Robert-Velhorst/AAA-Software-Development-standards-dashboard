import type Database from 'better-sqlite3';
import { toFormulaSafeCsv } from '@aaa/schema';

export function buildPortfolioCsvExport(db: Database.Database): string {
  const rows = db
    .prepare(
      `SELECT r.slug, r.visibility, r.repo_category, r.expected_hosting,
              COALESCE(r.latest_score, 0) AS latest_score,
              COALESCE(r.raw_score, 0) AS raw_score,
              r.latest_tier, r.latest_stage_code, r.latest_maturity_stage,
              COALESCE(rs.ci_score, 0) AS ci_score,
              COALESCE(rs.security_score, 0) AS security_score,
              COALESCE(rs.docs_license_score, 0) AS docs_license_score,
              COALESCE(rs.deployment_score, 0) AS deployment_score,
              COALESCE(rs.open_advisories_critical, 0) AS open_crit,
              COALESCE(rs.open_advisories_high, 0) AS open_high,
              COALESCE(rs.spdx_license, '') AS spdx_license,
              COALESCE(rs.branch_protected, 'unknown') AS branch_protected,
              COALESCE(r.last_synced_at, '') AS last_synced_at
       FROM repositories r
       LEFT JOIN repo_snapshots rs ON rs.id = (
         SELECT id FROM repo_snapshots s2 WHERE s2.repo_id = r.id ORDER BY s2.captured_at DESC, s2.id DESC LIMIT 1
       )
       WHERE r.enabled = 1
       ORDER BY r.latest_score ASC, r.slug ASC`,
    )
    .all() as Array<Record<string, unknown>>;

  const headers = [
    'slug',
    'visibility',
    'repo_category',
    'expected_hosting',
    'latest_score',
    'raw_score',
    'latest_tier',
    'latest_stage_code',
    'latest_maturity_stage',
    'ci_score',
    'security_score',
    'docs_license_score',
    'deployment_score',
    'open_crit',
    'open_high',
    'spdx_license',
    'branch_protected',
    'last_synced_at',
  ];

  const dataRows = rows.map((r) => headers.map((h) => (r[h] ?? '') as string | number));
  return toFormulaSafeCsv(headers, dataRows);
}

export function buildComplianceBundleJson(db: Database.Database): Record<string, unknown> {
  const repos = db
    .prepare(
      `SELECT r.slug, r.visibility, r.repo_category, r.expected_hosting, r.latest_score, r.raw_score,
              r.latest_tier, r.latest_stage_code, r.latest_maturity_stage, r.last_synced_at
       FROM repositories r WHERE r.enabled = 1 ORDER BY r.slug ASC`,
    )
    .all();

  const waivers = db
    .prepare(
      `SELECT r.slug AS repoSlug, w.rule_id AS ruleId, w.exception_type AS exceptionType,
              w.justification, w.compensating_control AS compensatingControl,
              w.approver, w.status, w.expires_at AS expiresAt, w.created_at AS createdAt
       FROM waivers w JOIN repositories r ON r.id = w.repo_id
       ORDER BY w.created_at DESC`,
    )
    .all();

  const advisories = db
    .prepare(
      `SELECT r.slug AS repoSlug, sa.source_tool AS sourceTool, sa.package_name AS packageName,
              sa.ecosystem, sa.severity, sa.state, sa.cve_id AS cveId, sa.installed_version AS installedVersion,
              sa.fixed_version AS fixedVersion
       FROM security_advisories sa JOIN repositories r ON r.id = sa.repo_id
       WHERE sa.state = 'open'`,
    )
    .all();

  return {
    schemaVersion: '1.0',
    exportedAt: new Date().toISOString(),
    passiveComplianceBundle: true,
    repositories: repos,
    waivers,
    openAdvisories: advisories,
  };
}
