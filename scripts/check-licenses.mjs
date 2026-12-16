import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const lockPath = join(root, 'package-lock.json');

if (!existsSync(lockPath)) {
  process.stderr.write('Missing package-lock.json for dependency license audit.\n');
  process.exit(1);
}

const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
const forbiddenRe = /\b(AGPL|GPL|SSPL|CPAL|EUPL|Commons-Clause|BSL-1\.1)\b/i;
const conflicts = [];
let checked = 0;

for (const [pkgPath, meta] of Object.entries(lock.packages ?? {})) {
  if (!pkgPath || !pkgPath.includes('node_modules/')) continue;
  checked += 1;
  const lic = typeof meta.license === 'string'
    ? meta.license
    : Array.isArray(meta.licenses)
      ? meta.licenses.map((x) => x.type ?? x).join(' OR ')
      : '';
  if (lic && forbiddenRe.test(lic) && !/\b(OR|MIT|Apache-2\.0)\b/i.test(lic.replace(forbiddenRe, ''))) {
    conflicts.push(`${pkgPath}: ${lic}`);
  }
}

if (conflicts.length > 0) {
  process.stderr.write(`Incompatible copyleft dependency licenses detected:\n${conflicts.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`Dependency license check passed (${checked} resolved packages compatible with Apache-2.0).\n`);
