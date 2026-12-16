import type Database from 'better-sqlite3';

export interface RuleTransition {
  ruleId: string;
  pillar: string;
  beforeStatus: string;
  afterStatus: string;
  severity: string;
  message: string;
}

export interface RepoRegressionDiff {
  repoSlug: string;
  latestSnapshotId: number | null;
  previousSnapshotId: number | null;
  scoreDelta: number;
  ciDelta: number;
  securityDelta: number;
  flippedRules: RuleTransition[];
  regressionSummary: string;
}

export function computeRepoRegressionDiff(db: Database.Database, repoSlug: string): RepoRegressionDiff {
  const repo = db
    .prepare('SELECT id FROM repositories WHERE slug = ?')
    .get(repoSlug) as { id: number } | undefined;
  if (!repo) {
    throw new Error(`Repository not found: ${repoSlug}`);
  }

  const snaps = db
    .prepare(
      `SELECT id, overall_score, ci_score, security_score, captured_at
       FROM repo_snapshots
       WHERE repo_id = ?
       ORDER BY captured_at DESC, id DESC
       LIMIT 2`,
    )
    .all(repo.id) as Array<{
    id: number;
    overall_score: number;
    ci_score: number;
    security_score: number;
    captured_at: string;
  }>;

  const latest = snaps[0];
  const prev = snaps[1];
  if (!latest) {
    return {
      repoSlug,
      latestSnapshotId: null,
      previousSnapshotId: null,
      scoreDelta: 0,
      ciDelta: 0,
      securityDelta: 0,
      flippedRules: [],
      regressionSummary: 'No snapshots recorded yet',
    };
  }

  if (!prev) {
    return {
      repoSlug,
      latestSnapshotId: latest.id,
      previousSnapshotId: null,
      scoreDelta: 0,
      ciDelta: 0,
      securityDelta: 0,
      flippedRules: [],
      regressionSummary: `Initial baseline captured (${latest.overall_score}%)`,
    };
  }

  const latestRules = db
    .prepare('SELECT rule_id, pillar, status, severity, message FROM rule_evaluations WHERE snapshot_id = ?')
    .all(latest.id) as Array<{ rule_id: string; pillar: string; status: string; severity: string; message: string }>;

  const prevRules = db
    .prepare('SELECT rule_id, status FROM rule_evaluations WHERE snapshot_id = ?')
    .all(prev.id) as Array<{ rule_id: string; status: string }>;

  const prevMap = new Map(prevRules.map((r) => [r.rule_id, r.status]));
  const flippedRules: RuleTransition[] = [];
  for (const r of latestRules) {
    const before = prevMap.get(r.rule_id);
    if (before && before !== r.status) {
      flippedRules.push({
        ruleId: r.rule_id,
        pillar: r.pillar,
        beforeStatus: before,
        afterStatus: r.status,
        severity: r.severity,
        message: r.message,
      });
    }
  }

  const scoreDelta = latest.overall_score - prev.overall_score;
  const ciDelta = latest.ci_score - prev.ci_score;
  const securityDelta = latest.security_score - prev.security_score;
  const dir = scoreDelta > 0 ? `+${scoreDelta}` : `${scoreDelta}`;

  return {
    repoSlug,
    latestSnapshotId: latest.id,
    previousSnapshotId: prev.id,
    scoreDelta,
    ciDelta,
    securityDelta,
    flippedRules,
    regressionSummary:
      flippedRules.length === 0
        ? `Score delta ${dir}% with no rule verdict transitions`
        : `Score delta ${dir}% with ${flippedRules.length} rule transition(s)`,
  };
}
