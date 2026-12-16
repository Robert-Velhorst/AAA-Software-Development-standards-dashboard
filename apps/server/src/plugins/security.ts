import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { redactSecrets } from '@aaa/schema';
import type { AppEnv } from '../config/env.js';
import { sha256Hex, timingSafeEqualHex } from '../auth/password.js';
import { SESSION_COOKIE_NAME, type ActiveSession, type SessionStore } from '../auth/session.js';

declare module 'fastify' {
  interface FastifyRequest {
    operatorSession?: ActiveSession;
  }
}

export async function registerSecurityPlugins(
  app: FastifyInstance,
  env: AppEnv,
  sessions: SessionStore,
): Promise<void> {
  await app.register(cookie, {
    secret: env.sessionSecret,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
      },
    },
    frameguard: { action: 'deny' },
    referrerPolicy: { policy: 'no-referrer' },
    hsts: {
      maxAge: 31_536_000,
      includeSubDomains: true,
    },
  });

  app.addHook('onSend', async (request, reply, payload) => {
    if (request.url.startsWith('/api/')) {
      if (!reply.hasHeader('Cache-Control')) {
        void reply.header('Cache-Control', 'no-store');
      }
      void reply.header('X-Robots-Tag', 'noindex, nofollow');
      void reply.header('X-Content-Type-Options', 'nosniff');
    }
    return payload;
  });

  app.setErrorHandler(async (error, request, reply) => {
    const status =
      typeof (error as { statusCode?: unknown }).statusCode === 'number'
        ? (error as { statusCode: number }).statusCode
        : 500;
    const rawMsg = error instanceof Error ? error.message : 'Internal Server Error';
    const safeDetail = status >= 500 && env.AAA_ENV === 'production'
      ? 'Internal server error'
      : redactSecrets(rawMsg);
    request.log.error({ errMessage: safeDetail, status }, 'request_error');
    return reply.code(status).type('application/problem+json').send({
      type: `https://httpstatuses.com/${status}`,
      title: status >= 500 ? 'Internal Server Error' : 'Request Error',
      status,
      detail: safeDetail,
      instance: request.url,
    });
  });

  app.decorate(
    'requireOperator',
    async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const token = request.cookies[SESSION_COOKIE_NAME];
      const active = sessions.getValidSession(token);
      if (active) {
        request.operatorSession = active;
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) {
          const csrf = request.headers['x-csrf-token'];
          const csrfStr = Array.isArray(csrf) ? csrf[0] : csrf;
          if (!sessions.verifyCsrf(active, csrfStr)) {
            await reply.code(403).send({
              type: 'https://httpstatuses.com/403',
              title: 'Forbidden',
              status: 403,
              detail: 'Invalid or missing X-CSRF-Token header',
            });
            return;
          }
        }
        return;
      }

      if (env.AAA_DEMO_MODE && env.AAA_ENV !== 'production') {
        request.operatorSession = {
          sessionIdHash: 'demo-sandbox-session',
          operatorId: 'demo-operator',
          csrfToken: 'demo-csrf-token',
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        };
        return;
      }

      await reply.code(401).send({
        type: 'https://httpstatuses.com/401',
        title: 'Unauthorized',
        status: 401,
        detail: 'Operator authentication required',
      });
    },
  );
}

export function verifyScopedBearerToken(
  authHeader: string | undefined,
  expectedSha256Hex: string | undefined,
): boolean {
  if (!authHeader || !expectedSha256Hex) return false;
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match?.[1]) return false;
  const providedHash = sha256Hex(match[1].trim());
  return timingSafeEqualHex(providedHash, expectedSha256Hex.trim().toLowerCase());
}

declare module 'fastify' {
  interface FastifyInstance {
    requireOperator: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}
