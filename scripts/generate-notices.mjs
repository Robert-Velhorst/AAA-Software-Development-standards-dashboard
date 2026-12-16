import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outPath = join(root, 'docs', 'THIRD_PARTY_NOTICES.md');
const lockPath = join(root, 'package-lock.json');
const checkOnly = process.argv.includes('--check');

const entries = new Map();
if (existsSync(lockPath)) {
  const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
  for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
    if (!pkgPath.includes('node_modules/') || meta.dev) continue;
    const cleanName = pkgPath.split('node_modules/').pop() ?? pkgPath;
    if (!cleanName || cleanName.startsWith('@aaa/')) continue;
    const ver = meta.version ?? 'unknown';
    const lic = typeof meta.license === 'string' ? meta.license : 'SEE-PACKAGE';
    entries.set(`${cleanName}@${ver}`, lic);
  }
}

const lines = [
  '# Third-Party Notices',
  '',
  'Production runtime dependencies resolved for `AAA-Software-Development-standards-dashboard` (Apache-2.0):',
  '',
  '| Package | Version | License |',
  '| --- | --- | --- |',
  ...[...entries.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([nv, lic]) => {
      const idx = nv.lastIndexOf('@');
      const name = nv.slice(0, idx);
      const ver = nv.slice(idx + 1);
      return `| \`${name}\` | \`${ver}\` | ${lic} |`;
    }),
  '',
];
const expected = lines.join('\n');

if (checkOnly) {
  if (!existsSync(outPath)) {
    process.stderr.write('docs/THIRD_PARTY_NOTICES.md missing; run node scripts/generate-notices.mjs\n');
    process.exit(1);
  }
  const actual = readFileSync(outPath, 'utf8').replace(/\r\n/g, '\n');
  if (actual.trim() !== expected.trim()) {
    process.stderr.write('docs/THIRD_PARTY_NOTICES.md is out of date; regenerate via node scripts/generate-notices.mjs\n');
    process.exit(1);
  }
  process.stdout.write(`docs/THIRD_PARTY_NOTICES.md verified (${entries.size} runtime packages).\n`);
} else {
  writeFileSync(outPath, expected, 'utf8');
  process.stdout.write(`Generated docs/THIRD_PARTY_NOTICES.md (${entries.size} runtime packages).\n`);
}
