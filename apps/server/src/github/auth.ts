import { readFileSync } from 'node:fs';
import { assertStrictFilePermissions } from '../config/targets.js';
import type { AppEnv } from '../config/env.js';

export interface TokenScopeAuditResult {
  hasToken: boolean;
  readOnlyOk: boolean;
  scopes: string[];
  warnings: string[];
}

const WRITE_OR_ADMIN_SCOPES = new Set([
  'repo',
  'public_repo',
  'repo:status',
  'write:packages',
  'delete:packages',
  'write:org',
  'admin:org',
  'admin:repo_hook',
  'workflow',
  'delete_repo',
  'contents:write',
  'administration:write',
  'packages:write',
  'issues:write',
  'pull_requests:write',
]);

export function loadReadOnlyGithubToken(env: AppEnv): string | undefined {
  const isProd = env.AAA_ENV === 'production' || env.NODE_ENV === 'production';
  if (env.GITHUB_TOKEN_FILE) {
    assertStrictFilePermissions(env.GITHUB_TOKEN_FILE, isProd);
    const val = readFileSync(env.GITHUB_TOKEN_FILE, 'utf8').trim();
    return val.length > 0 ? val : undefined;
  }
  if (env.GITHUB_TOKEN && env.GITHUB_TOKEN.trim().length > 0) {
    return env.GITHUB_TOKEN.trim();
  }
  return undefined;
}

export function auditGithubTokenScopes(headerValue: string | null | undefined): TokenScopeAuditResult {
  if (!headerValue || headerValue.trim().length === 0) {
    return {
      hasToken: true,
      readOnlyOk: true,
      scopes: [],
      warnings: [],
    };
  }
  const scopes = headerValue
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const forbidden = scopes.filter((s) => WRITE_OR_ADMIN_SCOPES.has(s) || s.endsWith(':write'));
  if (forbidden.length > 0) {
    return {
      hasToken: true,
      readOnlyOk: false,
      scopes,
      warnings: [
        `SECURITY WARNING: GitHub token holds write/admin scope(s): ${forbidden.join(', ')}. AAA requires strictly read-only scopes.`,
      ],
    };
  }
  return {
    hasToken: true,
    readOnlyOk: true,
    scopes,
    warnings: [],
  };
}
