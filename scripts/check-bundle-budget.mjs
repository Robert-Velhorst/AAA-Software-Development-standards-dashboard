import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assetsDir = join(root, 'apps', 'web', 'dist', 'assets');
const args = process.argv.slice(2);
const maxKbIdx = args.indexOf('--max-gzip-kb');
const maxGzipKb = maxKbIdx >= 0 ? Number(args[maxKbIdx + 1]) : 250;
const reportMode = args.includes('--report');

const files = readdirSync(assetsDir).filter((f) => f.endsWith('.js') || f.endsWith('.css'));
let initialJsBytes = 0;
let initialCssBytes = 0;
const report = [];

for (const f of files) {
  const raw = readFileSync(join(assetsDir, f));
  const gzBytes = gzipSync(raw, { level: 9 }).byteLength;
  const isLazy = /FleetViewsPage|StandardsPage|PrintViewPage/i.test(f);
  if (f.endsWith('.js') && !isLazy) initialJsBytes += gzBytes;
  if (f.endsWith('.css')) initialCssBytes += gzBytes;
  report.push({ file: f, rawKb: Math.round((raw.byteLength / 1024) * 10) / 10, gzKb: Math.round((gzBytes / 1024) * 10) / 10, lazy: isLazy });
}

const totalInitialKb = Math.round(((initialJsBytes + initialCssBytes) / 1024) * 10) / 10;
if (reportMode) {
  process.stdout.write(JSON.stringify({ totalInitialKb, maxGzipKb, files: report }, null, 2) + '\n');
} else {
  process.stdout.write(`Initial web bundle gzip size: ${totalInitialKb} KB (limit: ${maxGzipKb} KB)\n`);
}

if (totalInitialKb > maxGzipKb) {
  process.stderr.write(`Bundle budget exceeded: ${totalInitialKb} KB > ${maxGzipKb} KB\n`);
  process.exit(1);
}
