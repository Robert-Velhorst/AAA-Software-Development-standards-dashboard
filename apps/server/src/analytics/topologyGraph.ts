import type Database from 'better-sqlite3';

export interface TopologyNode {
  slug: string;
  tier: string;
  score: number;
  downstreamImpactCount: number;
  dependsOn: string[];
  dependedOnBy: string[];
}

export interface TopologyGraphResult {
  nodes: TopologyNode[];
  edges: Array<{ from: string; to: string }>;
  cycles: string[][];
}

export function buildPortfolioTopologyGraph(db: Database.Database): TopologyGraphResult {
  const rows = db
    .prepare(
      `SELECT r.slug, r.latest_tier, COALESCE(r.latest_score, 0) AS score, COALESCE(ma.depends_on_json, '[]') AS deps
       FROM repositories r
       LEFT JOIN repo_metadata_artifacts ma ON ma.repo_id = r.id
       WHERE r.enabled = 1
       ORDER BY r.slug ASC`,
    )
    .all() as Array<{ slug: string; latest_tier: string; score: number; deps: string }>;

  const validSlugs = new Set(rows.map((r) => r.slug));
  const dependsOnMap = new Map<string, string[]>();
  const reverseMap = new Map<string, string[]>();
  const edges: Array<{ from: string; to: string }> = [];

  for (const r of rows) {
    reverseMap.set(r.slug, []);
  }

  for (const r of rows) {
    let parsed: string[] = [];
    try {
      parsed = JSON.parse(r.deps) as string[];
    } catch {
      parsed = [];
    }
    const filtered = parsed.filter((d) => validSlugs.has(d) && d !== r.slug);
    dependsOnMap.set(r.slug, filtered);
    for (const target of filtered) {
      edges.push({ from: r.slug, to: target });
      reverseMap.get(target)?.push(r.slug);
    }
  }

  // Transitive downstream blast radius calculation (BFS on reverseMap)
  function countDownstream(startSlug: string): number {
    const visited = new Set<string>();
    const queue = [...(reverseMap.get(startSlug) ?? [])];
    while (queue.length > 0) {
      const cur = queue.shift();
      if (!cur || visited.has(cur)) continue;
      visited.add(cur);
      for (const nxt of reverseMap.get(cur) ?? []) {
        if (!visited.has(nxt)) queue.push(nxt);
      }
    }
    return visited.size;
  }

  // Cycle detection via DFS color marking
  const color = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const cycles: string[][] = [];

  function dfs(slug: string): void {
    color.set(slug, 1);
    stack.push(slug);
    for (const next of dependsOnMap.get(slug) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const idx = stack.indexOf(next);
        if (idx >= 0) cycles.push([...stack.slice(idx), next]);
      } else if (state === 0) {
        dfs(next);
      }
    }
    stack.pop();
    color.set(slug, 2);
  }

  for (const r of rows) {
    if ((color.get(r.slug) ?? 0) === 0) {
      dfs(r.slug);
    }
  }

  const nodes: TopologyNode[] = rows.map((r) => ({
    slug: r.slug,
    tier: r.latest_tier,
    score: r.score,
    downstreamImpactCount: countDownstream(r.slug),
    dependsOn: dependsOnMap.get(r.slug) ?? [],
    dependedOnBy: reverseMap.get(r.slug) ?? [],
  }));

  return { nodes, edges, cycles };
}
