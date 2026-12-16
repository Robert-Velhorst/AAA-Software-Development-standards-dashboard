import { EventEmitter } from 'node:events';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyReply } from 'fastify';
import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import {
  generateSyntheticPortfolio,
  loadDefaultStandardsCatalog,
  redactSecrets,
  redactUnknown,
  toFormulaSafeCsv,
} from '@aaa/schema';
import { collectBackupStatus } from '../../src/analytics/backupStatusCollector.js';
import {
  hashPasswordArgon2id,
  hashPasswordScrypt,
  verifyPasswordHash,
} from '../../src/auth/password.js';
import { LoginRateLimiter } from '../../src/auth/session.js';
import { loadAppEnv } from '../../src/config/env.js';
import { TargetRegistry } from '../../src/config/targets.js';
import { openSqliteDatabase } from '../../src/db/client.js';
import { runMigrations } from '../../src/db/migrate.js';
import { evaluateRepoCompliance } from '../../src/eval/engine.js';
import { SseHub } from '../../src/events/sse.js';
import { assertAllowedOutboundUrl } from '../../src/github/allowlist.js';
import { auditGithubTokenScopes } from '../../src/github/auth.js';
import { GithubReadOnlyClient } from '../../src/github/client.js';
import { auditWorkflowYamlContent, computeFlakeAndDurationStats } from '../../src/github/collectors/ci.js';
import { inspectAgentConfigContent } from '../../src/github/collectors/deployment.js';
import { verifyFeaturesAndTestResultsMarkdown } from '../../src/github/collectors/docs.js';
import { collectProjectV2AndRoadmap } from '../../src/github/collectors/projectv2.js';
import {
  collectSecurityAdvisories,
  parseCycloneDxComponents,
  parseSarifFindings,
} from '../../src/github/collectors/security.js';
import { parseXlsxLiteralRows } from '../../src/imports/legacyParser.js';
import { measureRuntimeSelfTelemetry } from '../../src/telemetry/runtime.js';

describe('Compliance Evaluator & Security Primitives', () => {
  it('evaluates N/A rules, waivers, insufficient_scope, and stage classification accurately', () => {
    const catalog = loadDefaultStandardsCatalog();
    const bundles = generateSyntheticPortfolio(5, 5);
    const greenBundle = bundles[0];
    if (!greenBundle) throw new Error('Expected synthetic bundle');
    const evalGreen = evaluateRepoCompliance(greenBundle.telemetry, catalog);

    expect(evalGreen.tier).toBe('green');
    expect(evalGreen.results.find((r) => r.ruleId === 'P1-GO-01')?.status).toBe('na');
    expect(evalGreen.results.find((r) => r.ruleId === 'P1-PY-01')?.status).toBe('na');

    // Critical vulnerability drops repo to red tier even if docs are clean
    const redCritical = evaluateRepoCompliance(
      { ...greenBundle.telemetry, openAdvisoriesCritical: 1 },
      catalog,
    );
    expect(redCritical.tier).toBe('red');
    expect(redCritical.results.find((r) => r.ruleId === 'SEC-001')?.status).toBe('fail');

    // Active waiver flips fail -> waived without mutating rawStatus
    const waivedEval = evaluateRepoCompliance(
      { ...greenBundle.telemetry, openAdvisoriesCritical: 1 },
      catalog,
      {
        waivers: [
          {
            id: 1,
            repoSlug: greenBundle.telemetry.slug,
            ruleId: 'SEC-001',
            findingFingerprint: null,
            exceptionType: 'compensating_control',
            justification: 'Isolated on internal bridge pending upstream patch release',
            compensatingControl: 'Hetzner private firewall ACL',
            trackingIssueUrl: null,
            approver: 'operator',
            status: 'active',
            expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
            createdAt: new Date().toISOString(),
          },
        ],
      },
    );
    const sec001 = waivedEval.results.find((r) => r.ruleId === 'SEC-001');
    expect(sec001?.rawStatus).toBe('fail');
    expect(sec001?.status).toBe('waived');
    expect(waivedEval.overallScore).toBeGreaterThan(waivedEval.rawScore);

    // Insufficient scope marks SEC-001/SEC-002 as insufficient_scope
    const scopeEval = evaluateRepoCompliance(greenBundle.telemetry, catalog, {
      securityScopeStatus: 'insufficient_scope',
    });
    expect(scopeEval.results.find((r) => r.ruleId === 'SEC-001')?.status).toBe('insufficient_scope');
  });

  it('enforces outbound SSRF allowlist and audits GitHub token write scopes', () => {
    expect(() =>
      assertAllowedOutboundUrl('https://api.github.com/repos/a/b', ['api.github.com'], false),
    ).not.toThrow();

    expect(() =>
      assertAllowedOutboundUrl('http://169.254.169.254/latest/meta-data', ['api.github.com'], false),
    ).toThrow(/must use https:/);

    expect(() =>
      assertAllowedOutboundUrl('https://169.254.169.254/latest/meta-data', ['api.github.com'], false),
    ).toThrow(/Host not in outbound allowlist|private or loopback/i);

    expect(() =>
      assertAllowedOutboundUrl('https://evil.example.com/hook', ['api.github.com'], false),
    ).toThrow(/allowlist/);

    const riskyScope = auditGithubTokenScopes('repo, workflow');
    expect(riskyScope.readOnlyOk).toBe(false);
    expect(riskyScope.scopes).toContain('repo');

    const publicRepoScope = auditGithubTokenScopes('public_repo');
    expect(publicRepoScope.readOnlyOk).toBe(false);

    const safeScope = auditGithubTokenScopes('read:org, read:project');
    expect(safeScope.readOnlyOk).toBe(true);
  });

  it('audits workflow hygiene, flake index, agent drift, SARIF, CycloneDX, and FEATURES links', () => {
    const wf = auditWorkflowYamlContent(
      '.github/workflows/ci.yml',
      `on:\n  push:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n`,
    );
    expect(wf.hasConcurrencyCancel).toBe(false);
    expect(wf.hasCache).toBe(false);
    expect(wf.hasDuplicateTriggers).toBe(true);

    const stats = computeFlakeAndDurationStats([
      {
        githubRunId: 1,
        workflowName: 'CI',
        headBranch: 'main',
        conclusion: 'success',
        runAttempt: 2,
        durationMs: 90_000,
        runStartedAt: new Date().toISOString(),
        htmlUrl: 'https://github.com/a/b/actions/runs/1',
      },
      {
        githubRunId: 2,
        workflowName: 'CI',
        headBranch: 'main',
        conclusion: 'failure',
        runAttempt: 1,
        durationMs: 30_000,
        runStartedAt: new Date().toISOString(),
        htmlUrl: 'https://github.com/a/b/actions/runs/2',
      },
    ]);
    expect(stats.passRate20).toBe(50);
    expect(stats.flakeIndex).toBe(50);

    const agentBad = inspectAgentConfigContent(
      'AGENTS.md',
      'Deploy on Vercel with git push --force using ghp_synthetic1234567890abcd',
      true,
    );
    expect(agentBad.length).toBeGreaterThanOrEqual(3);

    const featuresSummary = verifyFeaturesAndTestResultsMarkdown(
      '- ✅ Werkt Engine ([CORE-01](docs/MASTER_PLAN.md))\n- ⬜ Nog te bouwen [Broken](missing.md)\n',
      'HEAD commit abc1234 verified',
      ['docs/MASTER_PLAN.md', 'dev/FEATURES.md'],
      'abc1234999999',
    );
    expect(featuresSummary.workingCount).toBe(1);
    expect(featuresSummary.toBuildCount).toBe(1);
    expect(featuresSummary.brokenRelativeLinks).toEqual(['missing.md']);
    expect(featuresSummary.evidenceFreshness).toBe('current');

    const sarif = parseSarifFindings(
      JSON.stringify({
        runs: [{ tool: { driver: { name: 'semgrep' } }, results: [{ ruleId: 'ts.sqli', level: 'error' }] }],
      }),
      'example-org/app',
    );
    expect(sarif[0]?.severity).toBe('high');

    const sbom = parseCycloneDxComponents(
      JSON.stringify({
        components: [{ name: 'fastify', version: '5.2.1', licenses: [{ license: { id: 'MIT' } }] }],
      }),
    );
    expect(sbom[0]).toEqual({ name: 'fastify', version: '5.2.1', license: 'MIT' });
  });

  it('verifies Argon2id/scrypt hashing, login lockout, secret redaction, and safe OOXML XLSX parsing', async () => {
    const argonHash = await hashPasswordArgon2id('correct-horse-battery-staple');
    expect(await verifyPasswordHash('correct-horse-battery-staple', argonHash)).toBe(true);
    expect(await verifyPasswordHash('wrong-password', argonHash)).toBe(false);

    const scryptHash = hashPasswordScrypt('op-secret');
    expect(await verifyPasswordHash('op-secret', scryptHash)).toBe(true);

    const limiter = new LoginRateLimiter(2, 60_000);
    expect(limiter.recordFailure('1.2.3.4', 'sec').locked).toBe(false);
    expect(limiter.recordFailure('1.2.3.4', 'sec').locked).toBe(true);
    expect(limiter.check('1.2.3.4', 'sec').allowed).toBe(false);
    limiter.reset('1.2.3.4', 'sec');
    expect(limiter.check('1.2.3.4', 'sec').allowed).toBe(true);

    expect(redactSecrets('token=ghp_synthetic0123456789abcdef')).not.toContain('ghp_synthetic');

    // Minimal valid OOXML XLSX using fflate
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>slug</t></is></c><c r="B1" t="inlineStr"><is><t>stage</t></is></c><c r="C1" t="inlineStr"><is><t>score</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>example-org/example-repo-a</t></is></c><c r="B2" t="inlineStr"><is><t>S8</t></is></c><c r="C2"><v>94</v></c></row>
        </sheetData>
      </worksheet>`;
    const validXlsx = Buffer.from(
      zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'xl/worksheets/sheet1.xml': strToU8(sheetXml),
      }),
    );
    const parsedRows = parseXlsxLiteralRows(validXlsx);
    expect(parsedRows).toEqual([
      { slug: 'example-org/example-repo-a', stageCode: 'S8', overallScore: 94 },
    ]);

    const macroXlsx = Buffer.from(
      zipSync({
        'xl/vbaProject.bin': strToU8('malicious'),
        'xl/worksheets/sheet1.xml': strToU8(sheetXml),
      }),
    );
    expect(() => parseXlsxLiteralRows(macroXlsx)).toThrow(/Macro-enabled/);

    // Verify redaction of nested objects & formula-safe CSV quoting
    const redactedObj = redactUnknown({
      password: 'plain-password',
      nested: ['https://user:pass@example.com/path', { apiKey: 'xyz', ok: true, count: 42 }],
    }) as Record<string, unknown>;
    expect(redactedObj['password']).toBe('[REDACTED]');
    const nestedArr = redactedObj['nested'] as unknown[];
    expect(String(nestedArr[0])).toContain('https://[REDACTED]@example.com');
    expect((nestedArr[1] as Record<string, unknown>)['apiKey']).toBe('[REDACTED]');

    const safeCsv = toFormulaSafeCsv(['=SUM(A1)', 'Notes'], [['+cmd|calc', 'ghp_synthetic1234567890abcd']]);
    expect(safeCsv).toContain("\"'=SUM(A1)\"");
    expect(safeCsv).toContain("\"'+cmd|calc\"");
    expect(safeCsv).toContain('[REDACTED:GITHUB_PAT]');
  });

  it('collects Dependabot security advisories and ProjectV2/roadmap signals safely and handles 403 scope limits', async () => {
    const db = openSqliteDatabase({ dbPath: ':memory:' });
    runMigrations(db);

    const mockFetch: typeof fetch = (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = (init?.method ?? 'GET').toUpperCase();
      if (url.includes('/repos/example-org/secure-app/dependabot/alerts')) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              {
                number: 11,
                created_at: '2025-01-01T00:00:00Z',
                html_url: 'https://github.com/example-org/secure-app/security/dependabot/11',
                dependency: { package: { name: 'lodash', ecosystem: 'npm' } },
                security_advisory: { severity: 'critical', cve_id: 'CVE-2025-0001' },
                security_vulnerability: {
                  vulnerable_version_range: '< 4.17.21',
                  first_patched_version: { identifier: '4.17.21' },
                },
              },
              {
                number: 12,
                created_at: new Date().toISOString(),
                dependency: { package: { name: 'yaml', ecosystem: 'npm' } },
                security_advisory: { severity: 'low', ghsa_id: 'GHSA-1234-5678' },
              },
            ]),
            {
              status: 200,
              headers: {
                'content-type': 'application/json',
                'x-ratelimit-remaining': '4800',
                'x-oauth-scopes': 'read:org, read:project',
              },
            },
          ),
        );
      }
      if (url.includes('/repos/example-org/forbidden-app/dependabot/alerts')) {
        return Promise.resolve(
          new Response(JSON.stringify({ message: 'Resource not accessible by integration' }), {
            status: 403,
            headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4799' },
          }),
        );
      }
      if (url.includes('/repos/example-org/secure-app/issues?state=open')) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { number: 1, title: '[FEAT-01] Missing labels', labels: [] },
              { number: 2, title: '[FEAT-02] Labeled', labels: [{ name: 'feature' }] },
              { number: 3, title: '[CORE-02] PR ignored', pull_request: {}, labels: [] },
            ]),
            { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4798' } },
          ),
        );
      }
      if (url.includes('/repos/example-org/secure-app/issues?state=closed')) {
        return Promise.resolve(
          new Response(
            JSON.stringify([
              { number: 4, title: '[S1-01] Stage one closed' },
              { number: 5, title: '[S2-01] Stage two closed' },
            ]),
            { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4797' } },
          ),
        );
      }
      if (method === 'POST' && url.endsWith('/graphql')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              data: {
                user: {
                  projectV2: {
                    title: 'Portfolio Roadmap',
                    items: {
                      pageInfo: { hasNextPage: false, endCursor: null },
                      nodes: [
                        {
                          id: 'PVTI_1',
                          content: { title: '[CORE-01] Setup' },
                          fieldValues: {
                            nodes: [
                              { name: 'In Progress', field: { name: 'Status' } },
                              { name: 'P1', field: { name: 'Priority' } },
                            ],
                          },
                        },
                      ],
                    },
                  },
                },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json', 'x-ratelimit-remaining': '4796' } },
          ),
        );
      }
      return Promise.resolve(
        new Response('{}', { status: 404, headers: { 'x-ratelimit-remaining': '4795' } }),
      );
    };

    const client = new GithubReadOnlyClient({
      db,
      baseUrl: 'https://api.github.com',
      allowedHosts: ['api.github.com'],
      token: 'ghp_syntheticreadonlytoken1234',
      fetchImpl: mockFetch,
    });

    db.prepare(
      `INSERT INTO repositories (slug, display_name, visibility, repo_category, default_branch, expected_hosting)
       VALUES ('example-org/secure-app', 'secure-app', 'public', 'service', 'main', 'hetzner'),
              ('example-org/forbidden-app', 'forbidden-app', 'public', 'service', 'main', 'hetzner')`,
    ).run();

    const secOk = await collectSecurityAdvisories(client, 1, 'example-org/secure-app');
    expect(secOk.scopeStatus).toBe('ok');
    expect(secOk.critical).toBe(1);
    expect(secOk.low).toBe(1);
    expect(secOk.advisories[0]?.slaOverdue).toBe(true);

    const sec403 = await collectSecurityAdvisories(client, 2, 'example-org/forbidden-app');
    expect(sec403.scopeStatus).toBe('insufficient_scope');

    const proj = await collectProjectV2AndRoadmap(client, 1, 'example-org/secure-app', 'example-org', 46);
    expect(proj.unlabeledRoadmapIssues).toBe(1);
    expect(proj.roadmapStagesCompleted).toBe(2);
    expect(proj.projectItems[0]?.statusField).toBe('In Progress');

    const baseTmp = process.platform === 'win32' ? 'E:\\AI\\Temp' : '/tmp';
    mkdirSync(baseTmp, { recursive: true });
    const dir = mkdtempSync(join(baseTmp, 'aaa-targets-yaml-'));
    try {
      const yamlTargetsPath = join(dir, 'targets.yaml');
      writeFileSync(
        yamlTargetsPath,
        `version: "1.0"\nrepositories:\n  - slug: example-org/yaml-svc\n    visibility: public\n    category: service\n    expected_hosting: hetzner\n`,
      );
      const backupFile = join(dir, 'backup-status.json');
      writeFileSync(
        backupFile,
        JSON.stringify({
          lastBackupAt: new Date().toISOString(),
          lastRestoreTestAt: new Date().toISOString(),
          restoreDrillPassed: true,
          litestreamLagSeconds: 5,
          backupSizeBytes: 1024,
          targetStorage: 'hetzner-storagebox',
        }),
      );
      const dbFile = join(dir, 'metrics.sqlite');
      const diskDb = openSqliteDatabase({ dbPath: dbFile });
      runMigrations(diskDb);
      const env = loadAppEnv({
        NODE_ENV: 'test',
        AAA_ENV: 'test',
        AAA_TARGETS_PATH: yamlTargetsPath,
        AAA_BACKUP_STATUS_PATH: backupFile,
        AAA_DB_PATH: dbFile,
      });
      const reg = new TargetRegistry(env);
      expect(reg.getTargets()[0]?.slug).toBe('example-org/yaml-svc');
      expect(reg.reload().reloaded).toBe(true);

      const backupOk = collectBackupStatus(env);
      expect(backupOk.source).toBe('file');
      expect(backupOk.restoreDrillPassed).toBe(true);
      writeFileSync(backupFile, '{broken');
      expect(collectBackupStatus(env).restoreDrillPassed).toBe(false);

      const rt = measureRuntimeSelfTelemetry(diskDb, dbFile, 1);
      expect(rt.sqliteDbBytes).toBeGreaterThan(0);
      diskDb.close();

      // SSE hub capacity, broadcast, and shutdown
      const hub = new SseHub(1);
      const written: string[] = [];
      const emitter1 = Object.assign(new EventEmitter(), {
        write: (chunk: string) => {
          written.push(chunk);
          return true;
        },
        end: () => undefined,
      });
      const emitter2 = Object.assign(new EventEmitter(), {
        write: () => true,
        end: () => undefined,
      });
      expect(hub.addClient({ raw: emitter1 } as unknown as FastifyReply)).toBe(true);
      expect(hub.addClient({ raw: emitter2 } as unknown as FastifyReply)).toBe(false);
      expect(hub.clientCount).toBe(1);
      hub.broadcast('sync.completed', { status: 'completed' });
      expect(written.join('')).toContain('event: sync.completed');
      emitter1.emit('close');
      expect(hub.clientCount).toBe(0);
      hub.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
      db.close();
    }
  });
});
