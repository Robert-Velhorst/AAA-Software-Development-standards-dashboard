import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const path = join(root, 'dev', 'TEST-RESULTS.md');
if (!existsSync(path)) {
  process.stderr.write('Missing dev/TEST-RESULTS.md\n');
  process.exit(1);
}

const txt = readFileSync(path, 'utf8');
if (!/Commit|SHA|Status|Suites/i.test(txt) || txt.length < 100) {
  process.stderr.write('dev/TEST-RESULTS.md is incomplete or still a stub.\n');
  process.exit(1);
}
process.stdout.write('dev/TEST-RESULTS.md format & evidence structure verified.\n');
