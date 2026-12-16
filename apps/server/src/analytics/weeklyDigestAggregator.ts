import type Database from 'better-sqlite3';

export interface WeeklyDigestPayload {
  weekId: string;
  generatedAt: string;
  portfolioMeanScore: number;
  countsByTier: Record<string, number>;
  expiringWaiversSoon: Array<{ repoSlug: string; ruleId: string; expiresAt: string }>;
  openCriticalAdvisoriesTotal: number;
  unlabeledRoadmapTotal: number;
  topMovers: Array<{ slug: string; latestScore: number; latestTier: string; delta7d: number }>;
  markdownSummary: string;
}

export function getIsoWeekId(date = new Date()): string {
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = target.getUTCDay() || 7;
  target.setUTCDate(target.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(target.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((target.getTime() - yearStart.getTime()) / 86_400_000 + 1) / 7);
  return `${target.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export function generateWeeklyDigest(db: Database.Database, weekId = getIsoWeekId()): WeeklyDigestPayload {
  const repos = db
    .prepare(
      `SELECT id, slug, latest_score, latest_tier
       FROM repositories WHERE enabled = 1`,
    )
    .all() as Array<{ id: number; slug: string; latest_score: number | null; latest_tier: string }>;

  const countsByTier: Record<string, number> = { green: 0, amber: 0, red: 0, unknown: 0 };
  let sumScore = 0;
  let scoredCount = 0;
  for (const r of repos) {
    countsByTier[r.latest_tier] = (countsByTier[r.latest_tier] ?? 0) + 1;
    if (r.latest_score !== null) {
      sumScore += r.latest_score;
      scoredCount += 1;
    }
  }
  const portfolioMeanScore = scoredCount > 0 ? Math.round((sumScore / scoredCount) * 10) / 10 : 0;

  const soonCutoff = new Date(Date.now() + 14 * 86_400_000).toISOString();
  const expiringWaiversSoon = db
    .prepare(
      `SELECT r.slug AS repoSlug, w.rule_id AS ruleId, w.expires_at AS expiresAt
       FROM waivers w
       JOIN repositories r ON r.id = w.repo_id
       WHERE w.status = 'active' AND w.expires_at IS NOT NULL AND w.expires_at <= ?
       ORDER BY w.expires_at ASC`,
    )
    .all(soonCutoff) as Array<{ repoSlug: string; ruleId: string; expiresAt: string }>;

  const totalsRow = db
    .prepare(
      `SELECT COALESCE(SUM(open_advisories_critical), 0) AS crit,
              COALESCE(SUM(unlabeled_roadmap_issues), 0) AS unlabeled
       FROM repo_snapshots rs
       WHERE id IN (SELECT MAX(id) FROM repo_snapshots GROUP BY repo_id)`,
    )
    .get() as { crit: number; unlabeled: number };

  const cutoff7d = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const prevStmt = db.prepare(
    `SELECT overall_score FROM repo_snapshots
     WHERE repo_id = ? AND captured_at <= ?
     ORDER BY captured_at DESC LIMIT 1`,
  );

  const topMovers = repos
    .map((r) => {
      const prev = prevStmt.get(r.id, cutoff7d) as { overall_score: number } | undefined;
      const latest = r.latest_score ?? 0;
      const delta7d = prev ? latest - prev.overall_score : 0;
      return {
        slug: r.slug,
        latestScore: latest,
        latestTier: r.latest_tier,
        delta7d,
      };
    })
    .sort((a, b) => Math.abs(b.delta7d) - Math.abs(a.delta7d))
    .slice(0, 10);

  const generatedAt = new Date().toISOString();
  const lines = [
    `# AAA Portfolio Weekly Compliance Digest (${weekId})`,
    `Generated: ${generatedAt}`,
    '',
    `- Portfolio Mean Score: **${portfolioMeanScore}%** (${repos.length} repositories)`,
    `- Tiers: Green=${countsByTier['green'] ?? 0}, Amber=${countsByTier['amber'] ?? 0}, Red=${countsByTier['red'] ?? 0}`,
    `- Open Critical Advisories: ${totalsRow.crit}`,
    `- Expiring Waivers (< 14d): ${expiringWaiversSoon.length}`,
    '',
    '## Notable 7-Day Movers',
    ...topMovers.slice(0, 5).map((m) => `- \`${m.slug}\`: ${m.latestScore}% (${m.delta7d >= 0 ? `+${m.delta7d}` : m.delta7d}%)`),
  ];

  const payload: WeeklyDigestPayload = {
    weekId,
    generatedAt,
    portfolioMeanScore,
    countsByTier,
    expiringWaiversSoon,
    openCriticalAdvisoriesTotal: totalsRow.crit,
    unlabeledRoadmapTotal: totalsRow.unlabeled,
    topMovers,
    markdownSummary: lines.join('\n'),
  };

  db.prepare(
    `INSERT INTO weekly_digests (week_id, generated_at, payload_json)
     VALUES (?, ?, ?)
     ON CONFLICT(week_id) DO UPDATE SET
       generated_at = excluded.generated_at,
       payload_json = excluded.payload_json`,
  ).run(weekId, generatedAt, JSON.stringify(payload));

  return payload;
}

export function listWeeklyDigests(db: Database.Database): WeeklyDigestPayload[] {
  const rows = db
    .prepare('SELECT payload_json FROM weekly_digests ORDER BY week_id DESC LIMIT 24')
    .all() as Array<{ payload_json: string }>;
  return rows.map((r) => JSON.parse(r.payload_json) as WeeklyDigestPayload);
}
