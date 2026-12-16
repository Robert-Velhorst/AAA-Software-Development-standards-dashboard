import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const skipDirs = new Set(['.git', 'node_modules', 'dist', 'coverage', 'playwright-report', 'test-results', '.venv']);
const skipFiles = new Set(['check-public-sanitization.mjs', 'deployment.ts', 'localScanner.ts', 'eval-and-collectors.test.ts', '.gitleaks.toml']);

const forbiddenPatterns = [
  { name: 'GitHub PAT', re: /\b(ghp|github_pat|ghs)_(?!synthetic)[A-Za-z0-9_]{12,}/ },
  { name: 'Google API Key', re: /\bAIza[0-9A-Za-z\-_]{35}\b/ },
  { name: 'Private Key Header', re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Google Sheet ID leakage', re: /1fM-RNtHk5wHOEro3TjWKcubCu2pvGfhPgDl988xCgC0/ },
  { name: 'Private IP literal', re: /\b10\.0\.0\.\d+\b|\b192\.168\.1\.\d+\b/ },
];

if (existsSync(join(root, 'vercel.json')) || existsSync(join(root, '.vercel'))) {
  process.stderr.write('Sanitization failed: prohibited vercel.json or .vercel artifact at root\n');
  process.exit(1);
}

const findings = [];
function scan(dir) {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (skipDirs.has(ent.name)) continue;
    const full = join(dir, ent.name);
    if (ent.isDirectory()) {
      scan(full);
    } else if (ent.isFile() && !skipFiles.has(ent.name)) {
      if (/\.(png|jpg|gif|ico|woff2?|sqlite|pyc|gz|zip)$/i.test(ent.name)) continue;
      const text = readFileSync(full, 'utf8');
      for (const pat of forbiddenPatterns) {
        if (pat.re.test(text)) {
          findings.push(`${full}: matched ${pat.name}`);
        }
      }
    }
  }
}

scan(root);
if (findings.length > 0) {
  process.stderr.write(`Sanitization violations:\n${findings.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write('Public sanitization check passed (0 secrets/private leaks/vercel drift).\n');
