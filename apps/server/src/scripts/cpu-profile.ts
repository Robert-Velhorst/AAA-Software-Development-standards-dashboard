import { performance } from 'node:perf_hooks';
import { generateSyntheticPortfolio, loadDefaultStandardsCatalog } from '@aaa/schema';
import { evaluateRepoCompliance } from '../eval/engine.js';

const catalog = loadDefaultStandardsCatalog();
const bundles = generateSyntheticPortfolio(50, 10);
const t0 = performance.now();
for (let round = 0; round < 100; round++) {
  for (const b of bundles) {
    evaluateRepoCompliance(b.telemetry, catalog);
  }
}
const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
process.stdout.write(
  JSON.stringify({ evaluations: 5000, elapsedMs, usPerEval: Math.round((elapsedMs * 1000) / 5000) }) + '\n',
);
