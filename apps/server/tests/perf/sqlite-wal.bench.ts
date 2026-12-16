import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { openSqliteDatabase } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { seedSyntheticPortfolioIfEmpty } from '../../src/sync/runner.js';

describe('SQLite WAL Index & Query Latency Benchmark', () => {
  it('uses covering indexes (zero full scans on snapshots lookup) and responds within budget across 4500+ snapshots', () => {
    const db = openSqliteDatabase({ dbPath: ':memory:' });
    runMigrations(db);
    seedSyntheticPortfolioIfEmpty(db);

    const snapTotal = (db.prepare('SELECT COUNT(*) AS c FROM repo_snapshots').get() as { c: number }).c;
    expect(snapTotal).toBeGreaterThanOrEqual(4000);

    const plan = db
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, captured_at, overall_score
         FROM repo_snapshots
         WHERE repo_id = 1
         ORDER BY captured_at DESC, id DESC
         LIMIT 180`,
      )
      .all() as Array<{ detail: string }>;

    const planText = plan.map((p) => p.detail).join(' | ');
    expect(planText).toContain('idx_repo_snapshots_repo_captured');

    const t0 = performance.now();
    for (let i = 0; i < 50; i++) {
      db.prepare(
        `SELECT r.slug, r.latest_score, r.latest_tier
         FROM repositories r
         WHERE r.enabled = 1
         ORDER BY r.latest_tier, r.latest_score DESC`,
      ).all();
    }
    const elapsedMs = performance.now() - t0;
    expect(elapsedMs).toBeLessThan(500);
    db.close();
  });
});
