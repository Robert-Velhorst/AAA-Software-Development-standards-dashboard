import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type Database from 'better-sqlite3';
import { type AppEnv, loadAppEnv } from './config/env.js';
import { TargetRegistry } from './config/targets.js';
import { openSqliteDatabase } from './db/client.js';
import { runMigrations } from './db/migrate.js';
import { LoginRateLimiter, SessionStore } from './auth/session.js';
import { SseHub } from './events/sse.js';
import { registerSecurityPlugins } from './plugins/security.js';
import { registerAnalyticsRoutes } from './routes/analytics.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerPortfolioRoutes } from './routes/portfolio.js';
import { registerRepoRoutes } from './routes/repo.js';
import { registerSyncRoutes } from './routes/sync.js';
import { registerWaiverRoutes } from './routes/waivers.js';
import { runPortfolioSync, seedSyntheticPortfolioIfEmpty } from './sync/runner.js';
import { MetricsRegistry } from './telemetry/metrics.js';

export interface BuildServerOptions {
  env?: AppEnv;
  enableScheduler?: boolean;
  logger?: boolean;
}

export interface ServerContext {
  app: FastifyInstance;
  db: Database.Database;
  env: AppEnv;
  registry: TargetRegistry;
  sessions: SessionStore;
  sse: SseHub;
  metrics: MetricsRegistry;
}

export async function buildAaaServer(options: BuildServerOptions = {}): Promise<ServerContext> {
  const env = options.env ?? loadAppEnv();
  const db = openSqliteDatabase({ dbPath: env.AAA_DB_PATH });
  runMigrations(db);

  const registry = new TargetRegistry(env);
  const sessions = new SessionStore(db);
  const rateLimiter = new LoginRateLimiter();
  const sse = new SseHub(env.AAA_MAX_SSE_CLIENTS);
  sse.startHeartbeat();
  const metrics = new MetricsRegistry();

  if (env.AAA_ENV === 'synthetic') {
    seedSyntheticPortfolioIfEmpty(db);
  }

  const app = Fastify({
    logger: options.logger ?? env.NODE_ENV !== 'test',
    bodyLimit: 10 * 1024 * 1024,
    trustProxy: env.AAA_ENV === 'production',
  });

  await registerSecurityPlugins(app, env, sessions);
  await app.register(fastifyMultipart, {
    limits: {
      fileSize: 10 * 1024 * 1024,
      files: 1,
    },
  });

  app.addHook('onResponse', (request, reply, done) => {
    metrics.httpRequestsTotal.inc({
      method: request.method,
      route: request.routeOptions.url ?? request.url.split('?')[0] ?? 'unknown',
      status: String(reply.statusCode),
    });
    done();
  });

  registerHealthRoutes(app, { db, env, sse, metrics });
  registerAuthRoutes(app, { env, sessions, rateLimiter });
  registerPortfolioRoutes(app, db);
  registerRepoRoutes(app, { db, env, registry, sse });
  registerWaiverRoutes(app, db, sse);
  registerSyncRoutes(app, { db, env, registry, sse });
  registerAnalyticsRoutes(app, { db, env });

  // Serve built Vite SPA if present on disk
  const candidateRelDist = resolve(
    dirname(fileURLToPath(import.meta.url)),
    '../../../apps/web/dist',
  );
  const defaultDistDir = existsSync(join(candidateRelDist, 'index.html'))
    ? candidateRelDist
    : resolve(process.cwd(), 'apps', 'web', 'dist');
  const webDistDir = env.AAA_WEB_DIST_DIR ?? defaultDistDir;
  if (existsSync(join(webDistDir, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: webDistDir,
      prefix: '/',
      wildcard: false,
    });
    app.setNotFoundHandler((request, reply) => {
      const pathOnly = request.url.split('?')[0] ?? '/';
      if (
        pathOnly.startsWith('/api/') ||
        pathOnly === '/mcp' ||
        (pathOnly.startsWith('/.') && !pathOnly.startsWith('/.well-known/'))
      ) {
        return reply.code(404).send({
          type: 'https://httpstatuses.com/404',
          title: 'Not Found',
          status: 404,
          detail: `Route not found: ${request.method} ${pathOnly}`,
        });
      }
      return reply.sendFile('index.html');
    });
  }

  let schedulerTimer: NodeJS.Timeout | null = null;
  if (options.enableScheduler && env.AAA_ENV !== 'test') {
    const intervalMs = env.AAA_SYNC_INTERVAL_FULL_MINUTES * 60_000;
    schedulerTimer = setInterval(() => {
      void runPortfolioSync({
        db,
        env,
        registry,
        triggerType: 'scheduled',
        emitter: sse,
      }).catch((err: unknown) => {
        app.log.error({ err: err instanceof Error ? err.message : String(err) }, 'scheduled_sync_failed');
      });
    }, intervalMs);
    schedulerTimer.unref();
  }

  app.addHook('onClose', (_instance, done) => {
    if (schedulerTimer) clearInterval(schedulerTimer);
    sse.stop();
    db.close();
    done();
  });

  return { app, db, env, registry, sessions, sse, metrics };
}
