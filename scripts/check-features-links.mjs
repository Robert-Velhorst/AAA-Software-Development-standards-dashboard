import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const featuresPath = join(root, 'dev', 'FEATURES.md');
if (!existsSync(featuresPath)) {
  process.stderr.write('Missing dev/FEATURES.md\n');
  process.exit(1);
}

const content = readFileSync(featuresPath, 'utf8');
const relLinkRe = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g;
const broken = [];

for (const m of content.matchAll(relLinkRe)) {
  const target = m[1];
  if (!target || /^(https?:|mailto:|#)/i.test(target)) continue;
  const resolvedFromRoot = resolve(root, target.replace(/^\.\.\//, ''));
  const resolvedFromDev = resolve(root, 'dev', target);
  if (!existsSync(resolvedFromRoot) && !existsSync(resolvedFromDev)) {
    broken.push(target);
  }
}

if (broken.length > 0) {
  process.stderr.write(`Broken relative links in dev/FEATURES.md: ${broken.join(', ')}\n`);
  process.exit(1);
}
process.stdout.write('dev/FEATURES.md relative links verified cleanly.\n');
