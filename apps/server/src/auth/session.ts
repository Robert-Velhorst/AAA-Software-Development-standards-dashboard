import type Database from 'better-sqlite3';
import { createHmac, randomBytes } from 'node:crypto';
import { sha256Hex, timingSafeEqualHex } from './password.js';

export const SESSION_COOKIE_NAME = 'aaa_session';

export interface ActiveSession {
  sessionIdHash: string;
  operatorId: string;
  csrfToken: string;
  expiresAt: string;
}

interface LoginAttemptBucket {
  failures: number[];
  lockedUntilMs: number;
}

export class LoginRateLimiter {
  private readonly buckets = new Map<string, LoginAttemptBucket>();
  private readonly maxAttempts: number;
  private readonly windowMs: number;

  public constructor(maxAttempts = 5, windowMs = 15 * 60_000) {
    this.maxAttempts = maxAttempts;
    this.windowMs = windowMs;
  }

  private keyForIp(ip: string, secret: string): string {
    return createHmac('sha256', secret).update(ip).digest('hex').slice(0, 16);
  }

  public check(ip: string, secret: string, nowMs = Date.now()): {
    allowed: boolean;
    retryAfterSeconds: number;
    anonymizedIpHash: string;
  } {
    const key = this.keyForIp(ip, secret);
    const bucket = this.buckets.get(key);
    if (!bucket) {
      return { allowed: true, retryAfterSeconds: 0, anonymizedIpHash: key };
    }
    if (bucket.lockedUntilMs > nowMs) {
      return {
        allowed: false,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.lockedUntilMs - nowMs) / 1000)),
        anonymizedIpHash: key,
      };
    }
    bucket.failures = bucket.failures.filter((ts) => nowMs - ts < this.windowMs);
    if (bucket.failures.length >= this.maxAttempts) {
      bucket.lockedUntilMs = nowMs + this.windowMs;
      return {
        allowed: false,
        retryAfterSeconds: Math.ceil(this.windowMs / 1000),
        anonymizedIpHash: key,
      };
    }
    return { allowed: true, retryAfterSeconds: 0, anonymizedIpHash: key };
  }

  public recordFailure(ip: string, secret: string, nowMs = Date.now()): {
    locked: boolean;
    retryAfterSeconds: number;
    anonymizedIpHash: string;
  } {
    const key = this.keyForIp(ip, secret);
    const bucket = this.buckets.get(key) ?? { failures: [], lockedUntilMs: 0 };
    bucket.failures = bucket.failures.filter((ts) => nowMs - ts < this.windowMs);
    bucket.failures.push(nowMs);
    if (bucket.failures.length >= this.maxAttempts) {
      const exponent = Math.min(4, bucket.failures.length - this.maxAttempts);
      const lockMs = this.windowMs * 2 ** exponent;
      bucket.lockedUntilMs = nowMs + lockMs;
      this.buckets.set(key, bucket);
      return {
        locked: true,
        retryAfterSeconds: Math.ceil(lockMs / 1000),
        anonymizedIpHash: key,
      };
    }
    this.buckets.set(key, bucket);
    return { locked: false, retryAfterSeconds: 0, anonymizedIpHash: key };
  }

  public reset(ip: string, secret: string): void {
    this.buckets.delete(this.keyForIp(ip, secret));
  }
}

export class SessionStore {
  private readonly db: Database.Database;
  private readonly idleTtlMs: number;

  public constructor(db: Database.Database, idleTtlMs = 12 * 3_600_000) {
    this.db = db;
    this.idleTtlMs = idleTtlMs;
  }

  public createSession(operatorId: string): { rawToken: string; session: ActiveSession } {
    const rawToken = randomBytes(32).toString('hex');
    const sessionIdHash = sha256Hex(rawToken);
    const csrfToken = randomBytes(24).toString('hex');
    const expiresAt = new Date(Date.now() + this.idleTtlMs).toISOString();

    this.db
      .prepare(
        'INSERT INTO operator_sessions (id, operator_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(sessionIdHash, operatorId, csrfToken, expiresAt);

    return {
      rawToken,
      session: { sessionIdHash, operatorId, csrfToken, expiresAt },
    };
  }

  public getValidSession(rawToken: string | undefined): ActiveSession | null {
    if (!rawToken || rawToken.length < 32) return null;
    const sessionIdHash = sha256Hex(rawToken);
    const row = this.db
      .prepare('SELECT id, operator_id, csrf_token, expires_at FROM operator_sessions WHERE id = ?')
      .get(sessionIdHash) as
      | { id: string; operator_id: string; csrf_token: string; expires_at: string }
      | undefined;

    if (!row) return null;
    if (Date.parse(row.expires_at) <= Date.now()) {
      this.db.prepare('DELETE FROM operator_sessions WHERE id = ?').run(sessionIdHash);
      return null;
    }

    return {
      sessionIdHash: row.id,
      operatorId: row.operator_id,
      csrfToken: row.csrf_token,
      expiresAt: row.expires_at,
    };
  }

  public verifyCsrf(session: ActiveSession, providedToken: string | undefined): boolean {
    if (!providedToken) return false;
    return timingSafeEqualHex(session.csrfToken, providedToken);
  }

  public deleteSession(rawToken: string | undefined): void {
    if (!rawToken) return;
    const sessionIdHash = sha256Hex(rawToken);
    this.db.prepare('DELETE FROM operator_sessions WHERE id = ?').run(sessionIdHash);
  }

  public recordAuditEvent(
    actor: string,
    action: string,
    outcome: string,
    targetSlug: string | null = null,
    details: string | null = null,
  ): void {
    this.db
      .prepare(
        'INSERT INTO audit_events (actor, action, target_slug, outcome, details) VALUES (?, ?, ?, ?, ?)',
      )
      .run(actor, action, targetSlug, outcome, details);
  }
}
