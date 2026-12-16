import { generateSyntheticPortfolio, loadDefaultStandardsCatalog } from '@aaa/schema';
import { openSqliteDatabase } from '../db/client.js';
import { runMigrations } from '../db/migrate.js';
import { evaluateRepoCompliance } from '../eval/engine.js';
import { seedSyntheticPortfolioIfEmpty } from '../sync/runner.js';

// Memory leak / heap stability soak script for Pillar 3 verification
const iterations = Number(process.env['AAA_SOAK_ITERATIONS'] ?? 200);
const db = openSqliteDatabase({ dbPath: ':memory:' });
runMigrations(db);
const catalog = loadDefaultStandardsCatalog();
seedSyntheticPortfolioIfEmpty(db, catalog);
const synthetic = generateSyntheticPortfolio(25, 30);

const baselineRss = process.memoryUsage().heapUsed;
for (let i = 0; i < iterations; i++) {
  for (const b of synthetic) {
    evaluateRepoCompliance(b.telemetry, catalog);
  }
  db.prepare('SELECT id, slug, latest_score FROM repositories WHERE enabled = 1 ORDER BY latest_score ASC').all();
}
if (typeof globalThis.gc === 'function') {
  globalThis.gc();
}
const finalRss = process.memoryUsage().heapUsed;
const growthMb = Math.round(((finalRss - baselineRss) / (1024 * 1024)) * 100) / 100;
db.close();
process.stdout.write(
  JSON.stringify({ iterations, reposPerIter: synthetic.length, heapDeltaMb: growthMb }) + '\n',
);
if (growthMb > 64) {
  process.exit(1);
}
