import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { collectLocalDirectoryTelemetry } from '../src/localScanner.js';
import { runAaaCli } from '../src/aaa-cli.js';
import { runStandardsCtl } from '../src/standardsctl.js';
import { evaluateRepoCompliance } from '@aaa/server/eval';
import { loadDefaultStandardsCatalog } from '@aaa/schema';

describe('@aaa/cli Local Scanner, standardsctl & aaa-cli', () => {
  it('scans a local directory and runs standardsctl check-repo/check-pr/gates/export/status', async () => {
    const baseTmp = process.platform === 'win32' ? 'E:\\AI\\Temp' : '/tmp';
    mkdirSync(baseTmp, { recursive: true });
    const dir = mkdtempSync(join(baseTmp, 'aaa-cli-test-'));
    const outChunks: string[] = [];
    const errChunks: string[] = [];
    const stdoutSpy = vi
      .spyOn(process.stdout, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        outChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      });
    const stderrSpy = vi
      .spyOn(process.stderr, 'write')
      .mockImplementation((chunk: string | Uint8Array) => {
        errChunks.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
        return true;
      });

    const mockHealth = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => {
      mockHealth.listen(0, '127.0.0.1', () => {
        resolve();
      });
    });
    const addr = mockHealth.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;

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

      expect(await runStandardsCtl(['check-repo', '--path', dir, '--format', 'sarif'])).toBe(0);
      expect(outChunks.join('')).toContain('"$schema"');

      outChunks.length = 0;
      expect(await runStandardsCtl(['check-pr', '--path', dir, '--format', 'markdown'])).toBe(0);
      expect(outChunks.join('')).toContain('## AAA Compliance Report');

      outChunks.length = 0;
      expect(await runStandardsCtl(['check-repo', '--path', dir, '--format', 'json', '--min-score', '101'])).toBe(1);
      expect(errChunks.join('')).toContain('below required threshold');

      outChunks.length = 0;
      expect(await runStandardsCtl(['gates', '--path', dir])).toBe(0);
      expect(outChunks.join('')).toContain('maturityStage');

      outChunks.length = 0;
      expect(await runStandardsCtl(['status', '--url', `http://127.0.0.1:${port}`])).toBe(0);
      expect(outChunks.join('')).toContain('"ok":true');

      const dbPath = join(dir, 'cli-test.sqlite');
      const prevDb = process.env['AAA_DB_PATH'];
      const prevEnv = process.env['AAA_ENV'];
      process.env['AAA_DB_PATH'] = dbPath;
      process.env['AAA_ENV'] = 'synthetic';
      try {
        expect(await runAaaCli(['seed:synthetic'])).toBe(0);
        expect(await runAaaCli(['sync:once'])).toBe(0);

        const snapPath = join(dir, 'snapshot.json');
        writeFileSync(
          snapPath,
          JSON.stringify({
            schema_version: '1.0',
            source_tool: 'cli-test',
            generated_at: new Date().toISOString(),
            repositories: [
              {
                slug: 'example-org/example-repo-a',
                commit_sha: 'abcdef1',
                worktree_state: 'clean',
                four_pillar: {
                  needed_layers: 8,
                  confirmed_layers: 8,
                  na_layers: 13,
                  p1_summary: '8/8',
                  p2_summary: '8/8',
                  p3_summary: '8/8',
                  p4_summary: '8/8',
                  cells: { p1_repo: 'PASS' },
                },
              },
            ],
          }),
        );
        expect(await runAaaCli(['import:snapshot', snapPath])).toBe(0);
        expect(await runAaaCli(['import:snapshot'])).toBe(1);
        expect(await runAaaCli(['--help'])).toBe(0);
        expect(await runAaaCli(['unknown-command'])).toBe(1);

        outChunks.length = 0;
        expect(await runStandardsCtl(['export', '--db', dbPath, '--format', 'json'])).toBe(0);
        expect(outChunks.join('')).toContain('passiveComplianceBundle');

        outChunks.length = 0;
        expect(await runStandardsCtl(['export', '--db', dbPath, '--format', 'csv'])).toBe(0);
        expect(outChunks.join('')).toContain('example-org/example-repo-a');
      } finally {
        if (prevDb === undefined) delete process.env['AAA_DB_PATH'];
        else process.env['AAA_DB_PATH'] = prevDb;
        if (prevEnv === undefined) delete process.env['AAA_ENV'];
        else process.env['AAA_ENV'] = prevEnv;
      }

      expect(await runStandardsCtl(['--help'])).toBe(0);
      expect(await runStandardsCtl(['nonexistent'])).toBe(1);

      // Verify Python, Go, root Dockerfile, CLI bin, and AGENTS.md drift detection branches
      const polyDir = join(dir, 'polyglot-cli');
      mkdirSync(polyDir, { recursive: true });
      writeFileSync(join(polyDir, 'package.json'), JSON.stringify({ name: 'poly', bin: './cli.js' }));
      writeFileSync(join(polyDir, 'main.py'), 'print("ok")\n');
      writeFileSync(join(polyDir, 'main.go'), 'package main\n');
      writeFileSync(join(polyDir, 'Dockerfile'), 'FROM node:22-alpine\nUSER root\n');
      writeFileSync(
        join(polyDir, 'AGENTS.md'),
        'Deploy on Vercel with ghp_synthetic1234567890abcdef\n',
      );
      const polyTel = collectLocalDirectoryTelemetry(polyDir);
      expect(polyTel.repoCategory).toBe('cli');
      expect(polyTel.languages).toEqual(['typescript', 'python', 'go']);
      expect(polyTel.hasNonRootDockerfile).toBe(false);
      expect(polyTel.agentConfigIssues.length).toBeGreaterThanOrEqual(2);
    } finally {
      stdoutSpy.mockRestore();
      stderrSpy.mockRestore();
      mockHealth.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
