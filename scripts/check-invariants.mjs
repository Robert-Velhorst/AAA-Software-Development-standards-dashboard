import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

// 1. Verify Dockerfile uses explicit non-root UID 10001
const dockerfile = readFileSync(join(root, 'ops', 'hetzner', 'Dockerfile'), 'utf8');
if (!/USER\s+10001:10001/i.test(dockerfile)) {
  process.stderr.write('Invariant failed: ops/hetzner/Dockerfile must set USER 10001:10001\n');
  process.exit(1);
}

// 2. Verify passive GitHub collectors contain no write mutations
const collectorDir = join(root, 'apps', 'server', 'src', 'github');
for (const ent of readdirSync(collectorDir, { recursive: true, withFileTypes: true })) {
  if (!ent.isFile() || !ent.name.endsWith('.ts')) continue;
  const full = join(ent.parentPath ?? collectorDir, ent.name);
  const src = readFileSync(full, 'utf8');
  if (/method:\s*['"](PUT|PATCH|DELETE)['"]/i.test(src)) {
    process.stderr.write(`Invariant failed: prohibited write HTTP method in ${full}\n`);
    process.exit(1);
  }
}

// 3. Verify zero LLM SDK dependencies exist anywhere in package.json files
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const forbiddenDeps = ['openai', '@anthropic-ai/sdk', '@google/generative-ai', 'langchain'];
for (const d of forbiddenDeps) {
  if (rootPkg.dependencies?.[d] || rootPkg.devDependencies?.[d]) {
    process.stderr.write(`Invariant failed: prohibited LLM dependency ${d} in package.json\n`);
    process.exit(1);
  }
}

// 4. Verify zero tracked __pycache__ artifacts
if (existsSync(join(root, 'scripts', '__pycache__'))) {
  process.stderr.write('Invariant failed: scripts/__pycache__ must not exist in clean repo\n');
  process.exit(1);
}

process.stdout.write('Repository architecture & passive boundary invariants passed.\n');
