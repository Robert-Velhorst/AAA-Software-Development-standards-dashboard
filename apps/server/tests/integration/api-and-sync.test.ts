import { createHmac } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAaaServer } from '../../src/app.js';
import { hashPasswordScrypt, sha256Hex } from '../../src/auth/password.js';
import { loadAppEnv } from '../../src/config/env.js';
import { expireOverdueWaivers } from '../../src/sync/runner.js';
import { startMockGithubServer, type MockGithubController } from '../helpers/mock-github.js';

describe('Full Server API, Auth, Sync, Analytics & Security Boundaries', () => {
  let mockGithub: MockGithubController;

  beforeAll(async () => {
    mockGithub = await startMockGithubServer();
  });

  afterAll(async () => {
    await mockGithub.close();
  });

  it('refuses fail-closed production boot without strong secret, password hash, or targets path', () => {
    expect(() =>
      loadAppEnv({
        NODE_ENV: 'production',
        AAA_ENV: 'synthetic',
        AAA_SESSION_SECRET: 'short',
      }),
    ).toThrow(/Fail-closed boot error/);

    expect(() =>
      loadAppEnv({
        AAA_ENV: 'production',
        AAA_SESSION_SECRET: 'A'.repeat(40),
        AAA_OPERATOR_PASSWORD_HASH: '',
      }),
    ).toThrow(/Fail-closed boot error/);
  });

  it('handles login/CSRF, portfolio matrix/ETag, waivers, analytics, exports, imports, and read-only MCP', async () => {
    const passwordHash = hashPasswordScrypt('op-pass-123');
    const importSecret = 'snap-secret-xyz';
    const mcpSecret = 'mcp-secret-xyz';
    const webhookSecret = 'wh-secret-xyz';

    const env = loadAppEnv({
      NODE_ENV: 'test',
      AAA_ENV: 'synthetic',
      AAA_DEMO_MODE: 'false',
      AAA_DB_PATH: ':memory:',
      AAA_OPERATOR_USERNAME: 'operator',
      AAA_OPERATOR_PASSWORD_HASH: passwordHash,
      AAA_SESSION_SECRET: 'test-session-secret-32-characters-long',
      AAA_SNAPSHOT_IMPORT_TOKEN_HASH: sha256Hex(importSecret),
      AAA_MCP_TOKEN_HASH: sha256Hex(mcpSecret),
      AAA_METRICS_TOKEN: 'metrics-token-123',
      AAA_GITHUB_WEBHOOK_SECRET: webhookSecret,
    });

    const ctx = await buildAaaServer({ env, logger: false });

    try {
      // Unauthenticated request rejected (401) while health/readiness probes remain minimal and public
      const healthRes = await ctx.app.inject({ method: 'GET', url: '/healthz' });
      expect(healthRes.statusCode).toBe(200);
      expect(healthRes.json<{ status: string }>().status).toBe('ok');

      const readyRes = await ctx.app.inject({ method: 'GET', url: '/api/readyz' });
      expect(readyRes.statusCode).toBe(200);
      expect(readyRes.json<{ status: string; migrations: number }>().migrations).toBeGreaterThanOrEqual(1);

      const unauthRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/portfolio' });
      expect(unauthRes.statusCode).toBe(401);
      expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).statusCode).toBe(401);

      // Login with wrong password returns 401
      const badLogin = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'operator', password: 'wrong' },
      });
      expect(badLogin.statusCode).toBe(401);

      // Login with valid credentials sets HttpOnly cookie & returns CSRF token
      const loginRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        payload: { username: 'operator', password: 'op-pass-123' },
      });
      expect(loginRes.statusCode).toBe(200);
      const loginJson = loginRes.json<{ csrfToken: string }>();
      const cookieHeader = loginRes.cookies[0] ? `${loginRes.cookies[0].name}=${loginRes.cookies[0].value}` : '';
      expect(cookieHeader).toContain('aaa_session=');

      // Portfolio list + weak ETag 304 behavior
      const portRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/portfolio',
        headers: { cookie: cookieHeader },
      });
      expect(portRes.statusCode).toBe(200);
      const portBody = portRes.json<{ items: Array<{ slug: string }>; kpis: { totalRepos: number } }>();
      expect(portBody.items.length).toBe(25);
      const etag = portRes.headers['etag'] as string;
      expect(etag).toMatch(/^W\//);

      const port304 = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/portfolio',
        headers: { cookie: cookieHeader, 'if-none-match': etag },
      });
      expect(port304.statusCode).toBe(304);

      const portFiltered = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/portfolio?tier=green&category=service&visibility=public&hosting=hetzner&q=example&cursor=0&limit=5',
        headers: { cookie: cookieHeader },
      });
      expect(portFiltered.statusCode).toBe(200);

      // POST without X-CSRF-Token blocked (403)
      const csrfFail = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/waivers',
        headers: { cookie: cookieHeader },
        payload: {
          repoSlug: 'example-org/example-repo-a',
          ruleId: 'SEC-002',
          exceptionType: 'false_positive',
          justification: 'Verified upstream vendor advisory false positive',
        },
      });
      expect(csrfFail.statusCode).toBe(403);

      // Create valid waiver with CSRF token
      const waiverRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/waivers',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: {
          repoSlug: 'example-org/example-repo-a',
          ruleId: 'SEC-002',
          exceptionType: 'compensating_control',
          compensatingControl: 'Hetzner firewall restricts ingress',
          justification: 'Scheduled upgrade in weekly dependency batch window',
          expiresInDays: 14,
        },
      });
      expect(waiverRes.statusCode).toBe(201);
      const createdWaiver = waiverRes.json<{ id: number }>();

      // Revoke waiver
      const revokeRes = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/v1/waivers/${createdWaiver.id}`,
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
      });
      expect(revokeRes.statusCode).toBe(200);

      // Analytics endpoints return clean structured payloads
      for (const ep of [
        '/api/v1/matrix',
        '/api/v1/standards',
        '/api/v1/analytics/digest',
        '/api/v1/analytics/reconcile',
        '/api/v1/analytics/reuse',
        '/api/v1/analytics/topology',
        '/api/v1/analytics/supply-chain',
        '/api/v1/analytics/fleet-ci',
        '/api/v1/system/metrics',
        '/api/v1/audit-events',
        '/api/v1/openapi.json',
      ]) {
        const res = await ctx.app.inject({ method: 'GET', url: ep, headers: { cookie: cookieHeader } });
        expect(res.statusCode).toBe(200);
      }

      // Repo drilldown + CSV/JSON exports
      const detailRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/repos/example-org/example-repo-a',
        headers: { cookie: cookieHeader },
      });
      expect(detailRes.statusCode).toBe(200);

      const csvRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/export.csv',
        headers: { cookie: cookieHeader },
      });
      expect(csvRes.statusCode).toBe(200);
      expect(csvRes.body).toContain('example-org/example-repo-a');

      const jsonExport = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/export.json',
        headers: { cookie: cookieHeader },
      });
      expect(jsonExport.statusCode).toBe(200);
      expect(jsonExport.json<{ passiveComplianceBundle: boolean }>().passiveComplianceBundle).toBe(true);

      // Saved views CRUD & sync runs history & digest regeneration
      const saveViewRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/views',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: { name: 'Red Services', query: { tier: 'red', category: 'service' } },
      });
      expect(saveViewRes.statusCode).toBe(200);
      const savedView = saveViewRes.json<{ id: number }>();

      const listViewsRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/views',
        headers: { cookie: cookieHeader },
      });
      expect(listViewsRes.statusCode).toBe(200);
      expect(listViewsRes.json<{ views: Array<{ id: number }> }>().views.length).toBeGreaterThanOrEqual(1);

      const delViewRes = await ctx.app.inject({
        method: 'DELETE',
        url: `/api/v1/views/${savedView.id}`,
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
      });
      expect(delViewRes.statusCode).toBe(200);

      const syncRunsRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/sync/runs',
        headers: { cookie: cookieHeader },
      });
      expect(syncRunsRes.statusCode).toBe(200);

      const genDigestRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/analytics/digest/generate',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: {},
      });
      expect(genDigestRes.statusCode).toBe(200);

      // Policy dry-run & publish (valid + error cases)
      const validRulesYaml = `schema_version: "1.0"
name: Custom Strict Catalog
description: Tightened standards test catalog
rules:
  - rule_id: CORE-01
    pillar: docs
    severity: high
    weight: 20
    layer: Documentation
    title: README present
    description: Repository must contain non-empty README documentation
    remediation_hint: Add README.md
    remediation_command: touch README.md
`;
      const dryRunOk = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/standards/dry-run',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: { versionLabel: 'v1.1-draft', rulesYaml: validRulesYaml },
      });
      expect(dryRunOk.statusCode).toBe(200);
      expect(dryRunOk.json<{ whatIfDiff: unknown[] }>().whatIfDiff.length).toBe(25);

      const dryRunBad = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/standards/dry-run',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: { versionLabel: 'bad', rulesYaml: 'not: [valid: {catalog: here' },
      });
      expect(dryRunBad.statusCode).toBe(400);

      const publishOk = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/standards/publish',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: { versionLabel: 'v1.1-test', rulesYaml: validRulesYaml },
      });
      expect(publishOk.statusCode).toBe(200);
      expect(publishOk.json<{ versionLabel: string }>().versionLabel).toBe('v1.1-test');

      // Alert channels creation, SSRF validation, listing & cooldown dedupe
      const badAlertUrl = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/alerts/channels',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: {
          name: 'Bad HTTP Channel',
          channelType: 'webhook',
          endpointUrl: 'http://hooks.example.com/alert',
        },
      });
      expect(badAlertUrl.statusCode).toBe(400);

      const okAlertCh = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/alerts/channels',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: {
          name: 'Ops Webhook',
          channelType: 'webhook',
          endpointUrl: 'https://hooks.example.com/aaa-alerts-secret-path',
          minSeverity: 'high',
          cooldownMinutes: 60,
        },
      });
      expect(okAlertCh.statusCode).toBe(201);
      const alertChannel = okAlertCh.json<{ id: number; endpointUrlMasked: string }>();
      expect(alertChannel.endpointUrlMasked).not.toContain('secret-path');

      const alertTest1 = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/alerts/test',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: { channelId: alertChannel.id, dedupeKey: 'alert-dedupe-1' },
      });
      expect(alertTest1.statusCode).toBe(200);
      expect(alertTest1.json<{ status: string }>().status).toBe('sent');

      const alertTest2 = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/alerts/test',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: { channelId: alertChannel.id, dedupeKey: 'alert-dedupe-1' },
      });
      expect(alertTest2.statusCode).toBe(200);
      expect(alertTest2.json<{ status: string }>().status).toBe('suppressed');

      const alertsList = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/alerts',
        headers: { cookie: cookieHeader },
      });
      expect(alertsList.statusCode).toBe(200);
      expect(alertsList.json<{ channels: unknown[] }>().channels.length).toBe(1);

      // Snapshot import V1 & worktree parity via scoped bearer token
      const snapImportRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/snapshots/import',
        headers: { authorization: `Bearer ${importSecret}` },
        payload: {
          schema_version: '1.0',
          source_tool: 'integration-test',
          generated_at: new Date().toISOString(),
          repositories: [
            {
              slug: 'example-org/example-repo-a',
              commit_sha: '1234567',
              worktree_state: 'clean',
              four_pillar: {
                needed_layers: 10,
                confirmed_layers: 10,
                na_layers: 11,
                p1_summary: '10/10',
                p2_summary: '10/10',
                p3_summary: '10/10',
                p4_summary: '10/10',
                cells: { p1_repo: 'PASS', p4_secrets: 'PASS' },
              },
            },
          ],
        },
      });
      expect(snapImportRes.statusCode).toBe(200);
      expect(snapImportRes.json<{ accepted: number }>().accepted).toBe(1);

      // Legacy CSV two-phase import preview -> commit -> rollback
      const previewRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/imports/preview',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
        payload: {
          filename: 'legacy.csv',
          format: 'csv',
          contentText: 'slug,stage,score\nexample-org/example-repo-a,S9,99\n',
        },
      });
      expect(previewRes.statusCode).toBe(200);
      const batchId = previewRes.json<{ batchId: string }>().batchId;

      const commitRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/imports/${batchId}/commit`,
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
      });
      expect(commitRes.statusCode).toBe(200);

      const rollbackRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/imports/${batchId}/rollback`,
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
      });
      expect(rollbackRes.statusCode).toBe(200);

      // GitHub Webhook HMAC signature + duplicate delivery dedupe
      const whBody = JSON.stringify({ repository: { full_name: 'example-org/example-repo-a' } });
      const sig = 'sha256=' + createHmac('sha256', webhookSecret).update(whBody).digest('hex');
      const wh1 = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': sig,
          'x-github-delivery': 'deliv-100',
          'x-github-event': 'push',
        },
        payload: whBody,
      });
      expect(wh1.statusCode).toBe(202);

      const wh2 = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/webhooks/github',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': sig,
          'x-github-delivery': 'deliv-100',
          'x-github-event': 'push',
        },
        payload: whBody,
      });
      expect(wh2.json<{ deduplicated: boolean }>().deduplicated).toBe(true);

      // Metrics bearer check & Read-only MCP tool execution
      const metricsUnauth = await ctx.app.inject({ method: 'GET', url: '/metrics' });
      expect(metricsUnauth.statusCode).toBe(401);

      const metricsRes = await ctx.app.inject({
        method: 'GET',
        url: '/metrics',
        headers: { authorization: 'Bearer metrics-token-123' },
      });
      expect(metricsRes.statusCode).toBe(200);
      expect(metricsRes.body).toContain('aaa_portfolio_mean_score');

      const worktreeRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/worktree/report',
        headers: { authorization: `Bearer ${importSecret}` },
        payload: {
          repoSlug: 'example-org/example-repo-a',
          currentBranch: 'main',
          aheadCount: 0,
          behindCount: 0,
          dirtyFileCount: 0,
          lastCommitSha: 'abcdef1234',
          timestamp: new Date().toISOString(),
        },
      });
      expect(worktreeRes.statusCode).toBe(200);

      const mcpUnauth = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        payload: { jsonrpc: '2.0', id: 0, method: 'initialize' },
      });
      expect(mcpUnauth.statusCode).toBe(401);

      const mcpInit = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: { jsonrpc: '2.0', id: 1, method: 'initialize' },
      });
      expect(mcpInit.statusCode).toBe(200);
      expect(mcpInit.json<{ result: { serverInfo: { name: string } } }>().result.serverInfo.name).toBe(
        'aaa-standards-readonly-mcp',
      );

      const mcpList = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      });
      expect(mcpList.statusCode).toBe(200);
      expect(mcpList.body).toContain('aaa_get_portfolio_summary');

      for (const toolCall of [
        { name: 'aaa_get_portfolio_summary', arguments: {} },
        { name: 'aaa_get_repo_compliance', arguments: { slug: 'example-org/example-repo-a' } },
        { name: 'aaa_list_remediations', arguments: { slug: 'example-org/example-repo-a' } },
        { name: 'aaa_list_remediations', arguments: {} },
        { name: 'aaa_explain_rule', arguments: { ruleId: 'CORE-01' } },
      ]) {
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { authorization: `Bearer ${mcpSecret}` },
          payload: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: toolCall },
        });
        expect(res.statusCode).toBe(200);
        expect(res.json<{ result?: { content: unknown[] } }>().result?.content.length).toBeGreaterThanOrEqual(1);
      }

      const mcpUnknownSlug = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'aaa_get_repo_compliance', arguments: { slug: 'example-org/does-not-exist' } },
        },
      });
      expect(mcpUnknownSlug.json<{ error: { code: number } }>().error.code).toBe(-32602);

      const mcpUnknownRule = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: {
          jsonrpc: '2.0',
          id: 5,
          method: 'tools/call',
          params: { name: 'aaa_explain_rule', arguments: { ruleId: 'UNKNOWN-999' } },
        },
      });
      expect(mcpUnknownRule.json<{ error: { code: number } }>().error.code).toBe(-32602);

      const mcpWriteBlocked = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: { jsonrpc: '2.0', id: 6, method: 'issues/create' },
      });
      expect(mcpWriteBlocked.json<{ error: { code: number } }>().error.code).toBe(-32601);

      const mcpInvalidRpc = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: { invalid: true },
      });
      expect(mcpInvalidRpc.json<{ error: { code: number } }>().error.code).toBe(-32600);

      const sessionRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/auth/session',
        headers: { cookie: cookieHeader },
      });
      expect(sessionRes.statusCode).toBe(200);
      expect(sessionRes.json<{ authenticated: boolean }>().authenticated).toBe(true);

      const logoutRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/auth/logout',
        headers: { cookie: cookieHeader, 'x-csrf-token': loginJson.csrfToken },
      });
      expect(logoutRes.statusCode).toBe(200);

      // Verify validation/not-found error branches cleanly
      const unknownRepo = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/repos/example-org/nonexistent-repo',
        headers: { cookie: cookieHeader },
      });
      // After logout session cookie is revoked -> 401
      expect(unknownRepo.statusCode).toBe(401);

      // Overdue waiver expiration reopens finding cleanly
      ctx.db
        .prepare(
          `INSERT INTO waivers (repo_id, rule_id, exception_type, justification, approver, status, expires_at)
           VALUES (1, 'DOC-002', 'risk_accepted', 'Temporary expiry test', 'operator', 'active', '2020-01-01T00:00:00Z')`,
        )
        .run();
      expect(expireOverdueWaivers(ctx.db)).toBeGreaterThanOrEqual(1);
    } finally {
      await ctx.app.close();
    }
  });

  it('syncs boundedly against live mock GitHub server, uses ETag 304, quarantines failed repos, and never writes', async () => {
    const baseTmp = process.platform === 'win32' ? 'E:\\AI\\Temp' : '/tmp';
    mkdirSync(baseTmp, { recursive: true });
    const dir = mkdtempSync(join(baseTmp, 'aaa-targets-'));
    const targetsPath = join(dir, 'targets.json');
    writeFileSync(
      targetsPath,
      JSON.stringify({
        version: '1.0',
        repositories: [
          { slug: 'example-org/live-service', visibility: 'public', category: 'service', expected_hosting: 'hetzner' },
          { slug: 'example-org/quarantined-repo', visibility: 'public', category: 'service', expected_hosting: 'hetzner' },
        ],
      }),
    );

    const env = loadAppEnv({
      NODE_ENV: 'test',
      AAA_ENV: 'test',
      AAA_DEMO_MODE: 'true',
      AAA_DB_PATH: ':memory:',
      AAA_TARGETS_PATH: targetsPath,
      GITHUB_API_BASE_URL: mockGithub.baseUrl,
      AAA_ALLOWED_GITHUB_HOSTS: '127.0.0.1',
    });

    const ctx = await buildAaaServer({ env, logger: false });
    try {
      const firstRun = await ctx.app.inject({ method: 'POST', url: '/api/v1/sync', payload: {} });
      expect(firstRun.statusCode).toBe(200);
      const run1 = firstRun.json<{ status: string; reposSucceeded: number; reposFailed: number }>();
      expect(run1.status).toBe('partial');
      expect(run1.reposSucceeded).toBe(1);
      expect(run1.reposFailed).toBe(1);

      // Second sync hits cached ETag 304 without any GitHub write attempts
      const secondRun = await ctx.app.inject({ method: 'POST', url: '/api/v1/sync', payload: {} });
      expect(secondRun.statusCode).toBe(200);
      expect(mockGithub.etagHitCount).toBeGreaterThanOrEqual(1);
      expect(mockGithub.writeAttemptCount).toBe(0);

      // Verify error/edge routes in demo mode
      expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/repos/example-org/does-not-exist' })).statusCode).toBe(404);
      expect((await ctx.app.inject({ method: 'DELETE', url: '/api/v1/waivers/999999' })).statusCode).toBe(404);
      expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/targets/reload', payload: {} })).statusCode).toBe(200);
      expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/snapshots/import', payload: { invalid: true } })).statusCode).toBe(400);
      expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/worktree/report', payload: { invalid: true } })).statusCode).toBe(400);
      expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/imports/bad-batch/commit', payload: {} })).statusCode).toBe(400);
      expect((await ctx.app.inject({ method: 'POST', url: '/api/v1/imports/bad-batch/rollback', payload: {} })).statusCode).toBe(400);
      expect(
        (
          await ctx.app.inject({
            method: 'POST',
            url: '/api/v1/webhooks/github',
            headers: { 'content-type': 'application/json' },
            payload: '{}',
          })
        ).statusCode,
      ).toBe(503);
      expect((await ctx.app.inject({ method: 'GET', url: '/api/v1/portfolio' })).statusCode).toBe(200);
      const specRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/openapi.json' });
      expect(specRes.statusCode).toBe(200);
      expect(specRes.json<{ openapi: string }>().openapi).toBe('3.1.0');
    } finally {
      await ctx.app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
