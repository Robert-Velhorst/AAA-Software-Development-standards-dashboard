import type Database from 'better-sqlite3';

export interface CrossRepoRuleCluster {
  ruleId: string;
  pillar: string;
  severity: string;
  affectedRepos: string[];
  affectedCount: number;
}

export interface SharedPackageCluster {
  packageName: string;
  versionsByRepo: Array<{ slug: string; version: string }>;
  repoCount: number;
  versionSpread: string[];
  hasDrift: boolean;
}

export interface ReuseHubReport {
  failingRuleClusters: CrossRepoRuleCluster[];
  sharedPackages: SharedPackageCluster[];
}

export function computeCrossRepoClusters(db: Database.Database): ReuseHubReport {
  const latestRules = db
    .prepare(
      `SELECT r.slug, re.rule_id, re.pillar, re.severity, re.status
       FROM rule_evaluations re
       JOIN repo_snapshots rs ON rs.id = re.snapshot_id
       JOIN repositories r ON r.id = rs.repo_id
       WHERE rs.id IN (SELECT MAX(id) FROM repo_snapshots GROUP BY repo_id)
         AND re.status IN ('fail', 'warn')`,
    )
    .all() as Array<{ slug: string; rule_id: string; pillar: string; severity: string; status: string }>;

  const ruleMap = new Map<string, CrossRepoRuleCluster>();
  for (const row of latestRules) {
    const existing = ruleMap.get(row.rule_id) ?? {
      ruleId: row.rule_id,
      pillar: row.pillar,
      severity: row.severity,
      affectedRepos: [],
      affectedCount: 0,
    };
    existing.affectedRepos.push(row.slug);
    existing.affectedCount = existing.affectedRepos.length;
    ruleMap.set(row.rule_id, existing);
  }

  const artifacts = db
    .prepare(
      `SELECT r.slug, ma.dependencies_json
       FROM repo_metadata_artifacts ma
       JOIN repositories r ON r.id = ma.repo_id
       WHERE r.enabled = 1`,
    )
    .all() as Array<{ slug: string; dependencies_json: string }>;

  const pkgMap = new Map<string, Array<{ slug: string; version: string }>>();
  for (const row of artifacts) {
    try {
      const deps = JSON.parse(row.dependencies_json) as Record<string, string>;
      for (const [pkg, ver] of Object.entries(deps)) {
        const list = pkgMap.get(pkg) ?? [];
        list.push({ slug: row.slug, version: ver });
        pkgMap.set(pkg, list);
      }
    } catch {
      // Ignore invalid JSON
    }
  }

  const sharedPackages: SharedPackageCluster[] = [];
  for (const [pkg, entries] of pkgMap.entries()) {
    if (entries.length < 2) continue;
    const versions = [...new Set(entries.map((e) => e.version))];
    sharedPackages.push({
      packageName: pkg,
      versionsByRepo: entries,
      repoCount: entries.length,
      versionSpread: versions,
      hasDrift: versions.length > 1,
    });
  }

  return {
    failingRuleClusters: [...ruleMap.values()].sort((a, b) => b.affectedCount - a.affectedCount),
    sharedPackages: sharedPackages.sort((a, b) => b.repoCount - a.repoCount),
  };
}
