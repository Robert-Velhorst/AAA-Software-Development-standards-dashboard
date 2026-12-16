import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const mdFiles = ['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'DEPLOYMENT_TARGET.md', 'PROJECT_DIRECTION.md'];

const docsDir = join(root, 'docs');
if (existsSync(docsDir)) {
  for (const f of readdirSync(docsDir)) {
    if (f.endsWith('.md')) mdFiles.push(join('docs', f));
  }
}
const adrDir = join(docsDir, 'adr');
if (existsSync(adrDir)) {
  for (const f of readdirSync(adrDir)) {
    if (f.endsWith('.md')) mdFiles.push(join('docs', 'adr', f));
  }
}

const linkRe = /\[[^\]]+\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g;
const broken = [];

for (const rel of mdFiles) {
  const full = join(root, rel);
  if (!existsSync(full)) continue;
  const txt = readFileSync(full, 'utf8');
  const baseDir = dirname(full);
  for (const m of txt.matchAll(linkRe)) {
    const target = m[1];
    if (!target || /^(https?:|mailto:|#)/i.test(target)) continue;
    if (!existsSync(resolve(baseDir, target)) && !existsSync(resolve(root, target))) {
      broken.push(`${rel} -> ${target}`);
    }
  }
}

if (broken.length > 0) {
  process.stderr.write(`Broken doc links:\n${broken.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`Verified relative links across ${mdFiles.length} markdown files.\n`);
