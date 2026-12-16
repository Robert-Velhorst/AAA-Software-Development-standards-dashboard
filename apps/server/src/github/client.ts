import type Database from 'better-sqlite3';
import { redactSecrets } from '@aaa/schema';
import { assertAllowedOutboundUrl } from './allowlist.js';
import { auditGithubTokenScopes, type TokenScopeAuditResult } from './auth.js';

export interface GithubClientOptions {
  db: Database.Database;
  baseUrl: string;
  allowedHosts: string[];
  token?: string | undefined;
  rateLimitFloor?: number;
  allowLoopbackForTests?: boolean;
  fetchImpl?: typeof fetch;
}

export interface GithubFetchResult<T> {
  status: number;
  fromCache: boolean;
  data: T;
  rateLimitRemaining: number | null;
  scopeAudit: TokenScopeAuditResult | null;
}

const MUTATION_HTTP_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export class GithubReadOnlyClient {
  private readonly db: Database.Database;
  private readonly baseUrl: string;
  private readonly allowedHosts: string[];
  private readonly token: string | undefined;
  private readonly rateLimitFloor: number;
  private readonly allowLoopbackForTests: boolean;
  private readonly fetchImpl: typeof fetch;
  public rateLimitRemaining: number | null = null;
  public circuitOpenUntilMs = 0;
  public consecutiveRateLimitErrors = 0;
  public lastScopeAudit: TokenScopeAuditResult | null = null;

  public constructor(opts: GithubClientOptions) {
    this.db = opts.db;
    this.baseUrl = opts.baseUrl.replace(/\/+$/, '');
    this.allowedHosts = opts.allowedHosts;
    this.token = opts.token;
    this.rateLimitFloor = opts.rateLimitFloor ?? 150;
    this.allowLoopbackForTests = opts.allowLoopbackForTests ?? false;
    this.fetchImpl = opts.fetchImpl ?? fetch;

    assertAllowedOutboundUrl(this.baseUrl, this.allowedHosts, this.allowLoopbackForTests);
  }

  public isCircuitOpen(nowMs = Date.now()): boolean {
    return this.circuitOpenUntilMs > nowMs;
  }

  public assertReadOnlyMethod(method: string, path: string): void {
    const upper = method.toUpperCase();
    if (upper === 'GET') return;
    if (upper === 'POST' && path.replace(/^\/+/, '') === 'graphql') return;
    throw new Error(
      `PASSIVE BOUNDARY VIOLATION: Refused non-read-only GitHub REST method ${upper} on ${path}`,
    );
  }

  public async requestJson<T>(
    path: string,
    repoId: number | null = null,
    method: 'GET' | 'POST' = 'GET',
    body?: { query: string; variables?: Record<string, unknown> },
  ): Promise<GithubFetchResult<T>> {
    this.assertReadOnlyMethod(method, path);
    if (method === 'POST' && body && /\bmutation\b/i.test(body.query)) {
      throw new Error('PASSIVE BOUNDARY VIOLATION: GraphQL mutations are strictly prohibited');
    }

    if (this.isCircuitOpen()) {
      throw new Error('GitHub API circuit breaker open due to rate-limit floor');
    }

    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    const fullUrl = `${this.baseUrl}${cleanPath}`;
    assertAllowedOutboundUrl(fullUrl, this.allowedHosts, this.allowLoopbackForTests);

    const cacheKey = `${method}:${fullUrl}:${body ? JSON.stringify(body) : ''}`;
    const cached =
      method === 'GET'
        ? (this.db
            .prepare('SELECT etag, payload_json FROM github_etag_cache WHERE cache_key = ?')
            .get(cacheKey) as { etag: string | null; payload_json: string | null } | undefined)
        : undefined;

    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'AAA-Standards-Dashboard/0.1.0 (+https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard)',
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (this.token) {
      headers['Authorization'] = `Bearer ${this.token}`;
    }
    if (cached?.etag && method === 'GET') {
      headers['If-None-Match'] = cached.etag;
    }
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json';
    }

    const response = await this.fetchImpl(fullUrl, {
      method,
      headers,
      redirect: 'manual',
      ...(method === 'POST' && body ? { body: JSON.stringify(body) } : {}),
    });

    if (response.status >= 300 && response.status < 400 && response.status !== 304) {
      const location = response.headers.get('location') ?? '';
      assertAllowedOutboundUrl(location, this.allowedHosts, this.allowLoopbackForTests);
      throw new Error(`Blocked unexpected HTTP ${response.status} redirect from GitHub endpoint`);
    }

    const scopesHeader = response.headers.get('x-oauth-scopes');
    const scopeAudit = scopesHeader ? auditGithubTokenScopes(scopesHeader) : null;
    if (scopeAudit) {
      this.lastScopeAudit = scopeAudit;
    }

    const remainingHeader = response.headers.get('x-ratelimit-remaining');
    if (remainingHeader !== null) {
      const rem = Number(remainingHeader);
      if (Number.isFinite(rem)) {
        this.rateLimitRemaining = rem;
        if (rem <= this.rateLimitFloor) {
          this.circuitOpenUntilMs = Date.now() + 60 * 60_000;
        }
      }
    }

    if (response.status === 304 && cached?.payload_json) {
      this.consecutiveRateLimitErrors = 0;
      return {
        status: 304,
        fromCache: true,
        data: JSON.parse(cached.payload_json) as T,
        rateLimitRemaining: this.rateLimitRemaining,
        scopeAudit,
      };
    }

    if (response.status === 429 || (response.status === 403 && remainingHeader === '0')) {
      this.consecutiveRateLimitErrors += 1;
      const retryAfterSec = Number(response.headers.get('retry-after') ?? '60');
      if (this.consecutiveRateLimitErrors >= 2) {
        this.circuitOpenUntilMs = Date.now() + Math.max(60, retryAfterSec) * 1000;
      }
      throw new Error(`GitHub rate limit response (${response.status}), retry-after=${retryAfterSec}s`);
    }

    if (!response.ok) {
      const errText = redactSecrets(await response.text());
      throw new Error(`GitHub HTTP ${response.status} on ${cleanPath}: ${errText.slice(0, 240)}`);
    }

    this.consecutiveRateLimitErrors = 0;
    const text = await response.text();
    const parsed = JSON.parse(text) as T;
    const etag = response.headers.get('etag');

    if (method === 'GET' && etag) {
      this.db
        .prepare(
          `INSERT INTO github_etag_cache (cache_key, repo_id, etag, payload_json, updated_at)
           VALUES (?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
           ON CONFLICT(cache_key) DO UPDATE SET
             etag = excluded.etag,
             payload_json = excluded.payload_json,
             updated_at = excluded.updated_at`,
        )
        .run(cacheKey, repoId, etag, text);
    }

    return {
      status: response.status,
      fromCache: false,
      data: parsed,
      rateLimitRemaining: this.rateLimitRemaining,
      scopeAudit,
    };
  }

  public async rejectUnsafeRestMethod(method: string, path: string): Promise<never> {
    if (MUTATION_HTTP_METHODS.has(method.toUpperCase())) {
      this.assertReadOnlyMethod(method, path);
    }
    throw new Error(`Unsupported method ${method}`);
  }
}
