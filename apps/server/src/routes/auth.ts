import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { sha256Hex, timingSafeEqualHex, verifyPasswordHash } from '../auth/password.js';
import {
  SESSION_COOKIE_NAME,
  type LoginRateLimiter,
  type SessionStore,
} from '../auth/session.js';
import type { AppEnv } from '../config/env.js';

const LoginBodySchema = z.object({
  username: z.string().trim().min(1).max(120),
  password: z.string().min(1).max(256),
});

export function registerAuthRoutes(
  app: FastifyInstance,
  deps: {
    env: AppEnv;
    sessions: SessionStore;
    rateLimiter: LoginRateLimiter;
  },
): void {
  const { env, sessions, rateLimiter } = deps;

  app.post('/api/v1/auth/login', async (request, reply) => {
    const ip = request.ip || 'unknown';
    const check = rateLimiter.check(ip, env.sessionSecret);
    if (!check.allowed) {
      return reply
        .code(429)
        .header('Retry-After', String(check.retryAfterSeconds))
        .send({
          type: 'https://httpstatuses.com/429',
          title: 'Too Many Requests',
          status: 429,
          detail: `Too many failed login attempts. Retry after ${check.retryAfterSeconds}s.`,
        });
    }

    const parsed = LoginBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Bad Request',
        status: 400,
        detail: 'Username and password are required',
      });
    }

    const { username, password } = parsed.data;
    const expectedUserHash = sha256Hex(env.AAA_OPERATOR_USERNAME);
    const providedUserHash = sha256Hex(username);
    const userMatch = timingSafeEqualHex(providedUserHash, expectedUserHash);

    let passMatch = false;
    if (env.AAA_OPERATOR_PASSWORD_HASH) {
      passMatch = await verifyPasswordHash(password, env.AAA_OPERATOR_PASSWORD_HASH);
    } else if (env.AAA_ENV !== 'production') {
      passMatch = timingSafeEqualHex(sha256Hex(password), sha256Hex('synthetic-demo'));
    }

    if (!userMatch || !passMatch) {
      const failRes = rateLimiter.recordFailure(ip, env.sessionSecret);
      sessions.recordAuditEvent(
        username,
        'auth_login_failed',
        failRes.locked ? 'locked_out' : 'invalid_credentials',
        null,
        `ipHash=${failRes.anonymizedIpHash}`,
      );
      if (failRes.locked) {
        return reply
          .code(429)
          .header('Retry-After', String(failRes.retryAfterSeconds))
          .send({
            type: 'https://httpstatuses.com/429',
            title: 'Too Many Requests',
            status: 429,
            detail: `Too many failed login attempts. Locked for ${failRes.retryAfterSeconds}s.`,
          });
      }
      return reply.code(401).send({
        type: 'https://httpstatuses.com/401',
        title: 'Unauthorized',
        status: 401,
        detail: 'Invalid operator credentials',
      });
    }

    rateLimiter.reset(ip, env.sessionSecret);
    const { rawToken, session } = sessions.createSession(username);
    sessions.recordAuditEvent(username, 'auth_login_success', 'ok', null, `ipHash=${check.anonymizedIpHash}`);

    void reply.setCookie(SESSION_COOKIE_NAME, rawToken, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: env.cookieSecure,
      maxAge: 12 * 3600,
    });

    return {
      authenticated: true,
      operatorId: session.operatorId,
      csrfToken: session.csrfToken,
      expiresAt: session.expiresAt,
      demoMode: env.AAA_DEMO_MODE && env.AAA_ENV !== 'production',
    };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const rawToken = request.cookies[SESSION_COOKIE_NAME];
    const active = sessions.getValidSession(rawToken);
    if (active) {
      sessions.deleteSession(rawToken);
      sessions.recordAuditEvent(active.operatorId, 'auth_logout', 'ok');
    }
    void reply.clearCookie(SESSION_COOKIE_NAME, { path: '/' });
    return { authenticated: false };
  });

  app.get('/api/v1/auth/session', async (request, reply) => {
    const rawToken = request.cookies[SESSION_COOKIE_NAME];
    const active = sessions.getValidSession(rawToken);
    if (active) {
      return {
        authenticated: true,
        operatorId: active.operatorId,
        csrfToken: active.csrfToken,
        expiresAt: active.expiresAt,
        demoMode: env.AAA_DEMO_MODE && env.AAA_ENV !== 'production',
      };
    }

    if (env.AAA_DEMO_MODE && env.AAA_ENV !== 'production') {
      return {
        authenticated: true,
        operatorId: 'demo-operator',
        csrfToken: 'demo-csrf-token',
        expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        demoMode: true,
      };
    }

    return reply.code(401).send({
      type: 'https://httpstatuses.com/401',
      title: 'Unauthorized',
      status: 401,
      detail: 'No active operator session',
    });
  });
}
