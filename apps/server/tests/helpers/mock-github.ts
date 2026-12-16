import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface MockGithubController {
  baseUrl: string;
  etagHitCount: number;
  writeAttemptCount: number;
  requests: Array<{ method: string; url: string }>;
  close: () => Promise<void>;
}

function encodeBase64Content(text: string): Record<string, string> {
  return {
    encoding: 'base64',
    content: Buffer.from(text, 'utf8').toString('base64'),
  };
}

export async function startMockGithubServer(): Promise<MockGithubController> {
  const state = {
    etagHitCount: 0,
    writeAttemptCount: 0,
    requests: [] as Array<{ method: string; url: string }>,
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = req.url ?? '/';
    state.requests.push({ method, url });

    if (method !== 'GET' && url !== '/graphql') {
      state.writeAttemptCount += 1;
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Forbidden write in read-only mock' }));
      return;
    }

    res.setHeader('X-RateLimit-Remaining', '4800');
    res.setHeader('X-OAuth-Scopes', 'public_repo');

    const failSlug = '/repos/example-org/quarantined-repo';
    if (url.startsWith(failSlug)) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ message: 'Simulated upstream 500 error' }));
      return;
    }

    if (url === '/repos/example-org/live-service') {
      const etag = '"repo-v1"';
      if (req.headers['if-none-match'] === etag) {
        state.etagHitCount += 1;
        res.writeHead(304);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag });
      res.end(
        JSON.stringify({
          default_branch: 'main',
          open_issues_count: 1,
          license: { spdx_id: 'Apache-2.0' },
        }),
      );
      return;
    }

    if (url.startsWith('/repos/example-org/live-service/git/trees/')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          tree: [
            { path: 'README.md', type: 'blob', size: 1200 },
            { path: 'SECURITY.md', type: 'blob', size: 300 },
            { path: 'CONTRIBUTING.md', type: 'blob', size: 300 },
            { path: 'CODE_OF_CONDUCT.md', type: 'blob', size: 300 },
            { path: 'DEPLOYMENT_TARGET.md', type: 'blob', size: 300 },
            { path: 'Dockerfile', type: 'blob', size: 400 },
            { path: 'docs/MASTER_PLAN.md', type: 'blob', size: 1500 },
            { path: 'dev/FEATURES.md', type: 'blob', size: 500 },
            { path: 'dev/TEST-RESULTS.md', type: 'blob', size: 400 },
            { path: '.github/workflows/ci.yml', type: 'blob', size: 600 },
            { path: 'package.json', type: 'blob', size: 450 },
          ],
        }),
      );
      return;
    }

    if (url.includes('/contents/Dockerfile')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(encodeBase64Content('FROM node:22-bookworm-slim\nUSER 10001\n')));
      return;
    }

    if (url.includes('/contents/package.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          encodeBase64Content(
            JSON.stringify({ name: 'live-service', dependencies: { fastify: '^5.2.1', zod: '^3.24.2' } }),
          ),
        ),
      );
      return;
    }

    if (url.includes('/contents/dev/FEATURES.md')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(encodeBase64Content('- ✅ Werkt Core feature [CORE-01](#1)\n')));
      return;
    }

    if (url.includes('/contents/dev/TEST-RESULTS.md')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(encodeBase64Content('Verified on abc1234\n')));
      return;
    }

    if (url.includes('/contents/.github/workflows/ci.yml')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          encodeBase64Content(
            'name: CI\non:\n  push:\n    branches: [main]\nconcurrency:\n  group: ci\n  cancel-in-progress: true\njobs:\n  test:\n    steps:\n      - uses: actions/setup-node@v4\n        with:\n          cache: npm\n',
          ),
        ),
      );
      return;
    }

    if (url.includes('/commits/main')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ sha: 'abc1234567890' }));
      return;
    }

    if (url.includes('/languages')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ TypeScript: 25000 }));
      return;
    }

    if (url.includes('/branches/main/protection')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ enabled: true }));
      return;
    }

    if (url.includes('/branches?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ name: 'main' }]));
      return;
    }

    if (url.includes('/pulls?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }

    if (url.includes('/releases/latest')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ tag_name: 'v0.1.0' }));
      return;
    }

    if (url.includes('/actions/runs?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          workflow_runs: [
            {
              id: 5001,
              name: 'CI',
              head_branch: 'main',
              conclusion: 'success',
              run_attempt: 1,
              run_started_at: '2026-12-16T00:00:00Z',
              updated_at: '2026-12-16T00:01:00Z',
              html_url: 'https://github.com/example-org/live-service/actions/runs/5001',
            },
          ],
        }),
      );
      return;
    }

    if (url.includes('/dependabot/alerts')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([]));
      return;
    }

    if (url.includes('/issues?')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify([{ number: 1, title: '[CORE-01] Init', labels: [{ name: 'core' }] }]));
      return;
    }

    if (url === '/graphql' && method === 'POST') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          data: {
            user: {
              projectV2: {
                title: 'AAA Live Roadmap',
                items: {
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            },
          },
        }),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: `Unmocked path ${url}` }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    get etagHitCount() {
      return state.etagHitCount;
    },
    get writeAttemptCount() {
      return state.writeAttemptCount;
    },
    get requests() {
      return state.requests;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}
