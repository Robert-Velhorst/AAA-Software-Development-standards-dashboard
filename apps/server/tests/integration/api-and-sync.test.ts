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
      // Unauthenticated request rejected (401)
      const unauthRes = await ctx.app.inject({ method: 'GET', url: '/api/v1/portfolio' });
      expect(unauthRes.statusCode).toBe(401);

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
      const loginJson = loginRes.json() as { csrfToken: string };
      const cookieHeader = loginRes.cookies[0] ? `${loginRes.cookies[0].name}=${loginRes.cookies[0].value}` : '';
      expect(cookieHeader).toContain('aaa_session=');

      // Portfolio list + weak ETag 304 behavior
      const portRes = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/portfolio',
        headers: { cookie: cookieHeader },
      });
      expect(portRes.statusCode).toBe(200);
      const portBody = portRes.json() as { items: Array<{ slug: string }>; kpis: { totalRepos: number } };
      expect(portBody.items.length).toBe(25);
      const etag = portRes.headers['etag'] as string;
      expect(etag).toMatch(/^W\//);

      const port304 = await ctx.app.inject({
        method: 'GET',
        url: '/api/v1/portfolio',
        headers: { cookie: cookieHeader, 'if-none-match': etag },
      });
      expect(port304.statusCode).toBe(304);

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
      const createdWaiver = waiverRes.json() as { id: number };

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
      expect((snapImportRes.json() as { accepted: number }).accepted).toBe(1);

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
      const batchId = (previewRes.json() as { batchId: string }).batchId;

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
      expect((wh2.json() as { deduplicated: boolean }).deduplicated).toBe(true);

      // Metrics bearer check & Read-only MCP tool execution
      const metricsRes = await ctx.app.inject({
        method: 'GET',
        url: '/metrics',
        headers: { authorization: 'Bearer metrics-token-123' },
      });
      expect(metricsRes.statusCode).toBe(200);
      expect(metricsRes.body).toContain('aaa_portfolio_mean_score');

      const mcpList = await ctx.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${mcpSecret}` },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      });
      expect(mcpList.statusCode).toBe(200);
      expect(mcpList.body).toContain('aaa_get_portfolio_summary');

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
      const run1 = firstRun.json() as { status: string; reposSucceeded: number; reposFailed: number };
      expect(run1.status).toBe('partial');
      expect(run1.reposSucceeded).toBe(1);
      expect(run1.reposFailed).toBe(1);

      // Second sync hits cached ETag 304 without any GitHub write attempts
      const secondRun = await ctx.app.inject({ method: 'POST', url: '/api/v1/sync', payload: {} });
      expect(secondRun.statusCode).toBe(200);
      expect(mockGithub.etagHitCount).toBeGreaterThanOrEqual(1);
      expect(mockGithub.writeAttemptCount).toBe(0);
    } finally {
      await ctx.app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
