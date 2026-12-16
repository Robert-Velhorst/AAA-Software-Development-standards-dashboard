import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const srcMig = join(root, 'apps', 'server', 'src', 'db', 'migrations');
const distMig = join(root, 'apps', 'server', 'dist', 'db', 'migrations');

mkdirSync(distMig, { recursive: true });
for (const file of readdirSync(srcMig)) {
  if (file.endsWith('.sql')) {
    copyFileSync(join(srcMig, file), join(distMig, file));
  }
}
process.stdout.write(`Copied SQL migrations to ${distMig}\n`);
