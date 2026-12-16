import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { collectLocalDirectoryTelemetry } from '../src/localScanner.js';
import { evaluateRepoCompliance } from '@aaa/server/eval';
import { loadDefaultStandardsCatalog } from '@aaa/schema';

describe('@aaa/cli Local Scanner & Standards Inspector', () => {
  it('scans a local directory and computes SARIF/compliance verdicts without network', () => {
    const baseTmp = process.platform === 'win32' ? 'E:\\AI\\Temp' : '/tmp';
    mkdirSync(baseTmp, { recursive: true });
    const dir = mkdtempSync(join(baseTmp, 'aaa-cli-test-'));
    try {
      mkdirSync(join(dir, '.github', 'workflows'), { recursive: true });
      mkdirSync(join(dir, 'docs'), { recursive: true });
      mkdirSync(join(dir, 'dev'), { recursive: true });

      writeFileSync(join(dir, 'README.md'), 'A'.repeat(600));
      writeFileSync(join(dir, 'LICENSE'), 'Apache License\nVersion 2.0\n');
      writeFileSync(join(dir, 'SECURITY.md'), '# Security\n');
      writeFileSync(join(dir, 'CONTRIBUTING.md'), '# Contributing\n');
      writeFileSync(join(dir, 'CODE_OF_CONDUCT.md'), '# CoC\n');
      writeFileSync(join(dir, 'DEPLOYMENT_TARGET.md'), '# Hetzner EU\n');
      writeFileSync(join(dir, 'docs', 'MASTER_PLAN.md'), '# Plan\n');
      writeFileSync(join(dir, 'dev', 'FEATURES.md'), '- ✅ Werkt\n');
      writeFileSync(join(dir, 'dev', 'TEST-RESULTS.md'), 'Verified\n');
      writeFileSync(join(dir, '.github', 'workflows', 'ci.yml'), 'on: push\n');

      const tel = collectLocalDirectoryTelemetry(dir, 'example-org/local-cli-sample');
      const res = evaluateRepoCompliance(tel, loadDefaultStandardsCatalog());
      expect(res.overallScore).toBeGreaterThanOrEqual(85);
      expect(res.tier).toBe('green');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
