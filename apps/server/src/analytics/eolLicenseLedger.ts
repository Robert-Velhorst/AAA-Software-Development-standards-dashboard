import type Database from 'better-sqlite3';
import { loadEolCatalog } from '@aaa/schema';

export interface SupplyChainLedgerItem {
  slug: string;
  spdxLicense: string | null;
  eolStatus: string;
  licenseConflictCount: number;
  openCritical: number;
  openHigh: number;
  dependenciesCount: number;
}

export function buildEolAndLicenseLedger(db: Database.Database): {
  eolCatalog: ReturnType<typeof loadEolCatalog>;
  repositories: SupplyChainLedgerItem[];
} {
  const eolCatalog = loadEolCatalog();
  const rows = db
    .prepare(
      `SELECT r.slug,
              (SELECT rs.spdx_license FROM repo_snapshots rs WHERE rs.repo_id = r.id ORDER BY rs.captured_at DESC, rs.id DESC LIMIT 1) AS spdx_license,
              (SELECT rs.open_advisories_critical FROM repo_snapshots rs WHERE rs.repo_id = r.id ORDER BY rs.captured_at DESC, rs.id DESC LIMIT 1) AS crit,
              (SELECT rs.open_advisories_high FROM repo_snapshots rs WHERE rs.repo_id = r.id ORDER BY rs.captured_at DESC, rs.id DESC LIMIT 1) AS high,
              COALESCE(ma.eol_status, 'pass') AS eol_status,
              COALESCE(ma.license_conflict_count, 0) AS lic_conflicts,
              COALESCE(ma.dependencies_json, '{}') AS deps_json
       FROM repositories r
       LEFT JOIN repo_metadata_artifacts ma ON ma.repo_id = r.id
       WHERE r.enabled = 1
       ORDER BY r.slug ASC`,
    )
    .all() as Array<{
    slug: string;
    spdx_license: string | null;
    crit: number | null;
    high: number | null;
    eol_status: string;
    lic_conflicts: number;
    deps_json: string;
  }>;

  const repositories: SupplyChainLedgerItem[] = rows.map((row) => {
    let depsCount = 0;
    try {
      depsCount = Object.keys(JSON.parse(row.deps_json) as Record<string, unknown>).length;
    } catch {
      depsCount = 0;
    }
    return {
      slug: row.slug,
      spdxLicense: row.spdx_license,
      eolStatus: row.eol_status,
      licenseConflictCount: row.lic_conflicts,
      openCritical: row.crit ?? 0,
      openHigh: row.high ?? 0,
      dependenciesCount: depsCount,
    };
  });

  return { eolCatalog, repositories };
}
