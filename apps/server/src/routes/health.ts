import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import { sha256Hex, timingSafeEqualHex } from '../auth/password.js';
import { collectBackupStatus } from '../analytics/backupStatusCollector.js';
import type { AppEnv } from '../config/env.js';
import type { SseHub } from '../events/sse.js';
import type { MetricsRegistry } from '../telemetry/metrics.js';
import { measureRuntimeSelfTelemetry } from '../telemetry/runtime.js';

export function registerHealthRoutes(
  app: FastifyInstance,
  deps: {
    db: Database.Database;
    env: AppEnv;
    sse: SseHub;
    metrics: MetricsRegistry;
  },
): void {
  const { db, env, sse, metrics } = deps;

  const checkReadinessSnapshot = (): { ok: boolean; migrations: number } => {
    try {
      if (!db.open) {
        return { ok: false, migrations: 0 };
      }
      const row = db.prepare('SELECT 1 AS ok').get() as { ok: number };
      const migrationRow = db
        .prepare('SELECT COUNT(*) AS count FROM schema_migrations')
        .get() as { count: number };
      return {
        ok: row.ok === 1 && migrationRow.count > 0,
        migrations: migrationRow.count,
      };
    } catch {
      return { ok: false, migrations: 0 };
    }
  };

  let readinessState = checkReadinessSnapshot();
  const readinessTimer = setInterval(() => {
    readinessState = checkReadinessSnapshot();
  }, 15_000);
  readinessTimer.unref();
  app.addHook('onClose', (_instance, done) => {
    clearInterval(readinessTimer);
    done();
  });

  const healthHandler = (_request: FastifyRequest, reply: FastifyReply) => {
    const row = db.prepare('SELECT 1 AS ok').get() as { ok: number };
    return reply.send({
      status: row.ok === 1 ? 'ok' : 'degraded',
      mode: env.AAA_ENV === 'production' ? 'production' : 'sandbox',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    });
  };

  const readyHandler = (_request: FastifyRequest, reply: FastifyReply) => {
    const ready = db.open && readinessState.ok && readinessState.migrations > 0;
    return reply.code(ready ? 200 : 503).send({
      status: ready ? 'ready' : 'not_ready',
      migrations: ready ? readinessState.migrations : 0,
      mode: env.AAA_ENV === 'production' ? 'production' : 'sandbox',
      version: '0.1.0',
      timestamp: new Date().toISOString(),
    });
  };

  app.get('/healthz', healthHandler);
  app.get('/api/healthz', healthHandler);
  app.get('/readyz', readyHandler);
  app.get('/api/readyz', readyHandler);

  app.get('/metrics', async (request, reply) => {
    if (env.AAA_METRICS_TOKEN) {
      const auth = (request.headers.authorization ?? '').trim();
      const rawToken = auth.slice(0, 7).toLowerCase() === 'bearer ' ? auth.slice(7).trim() : '';
      const provided = rawToken ? sha256Hex(rawToken) : '';
      const expected = sha256Hex(env.AAA_METRICS_TOKEN);
      if (!timingSafeEqualHex(provided, expected)) {
        return reply.code(401).send({ error: 'Unauthorized metrics scrape' });
      }
    } else if (env.AAA_ENV === 'production') {
      return reply.code(403).send({ error: 'AAA_METRICS_TOKEN required in production' });
    }

    metrics.refreshFromDb(db, sse.clientCount);
    const body = await metrics.registry.metrics();
    return reply.type(metrics.registry.contentType).send(body);
  });

  app.get('/api/v1/system/metrics', { preHandler: app.requireOperator }, (_request, reply) => {
    const runtime = measureRuntimeSelfTelemetry(db, env.AAA_DB_PATH, sse.clientCount);
    const repoCount = (db.prepare('SELECT COUNT(*) AS c FROM repositories WHERE enabled = 1').get() as { c: number }).c;
    const snapCount = (db.prepare('SELECT COUNT(*) AS c FROM repo_snapshots').get() as { c: number }).c;
    const lastSync = db
      .prepare('SELECT id, status, started_at, finished_at, rate_limit_remaining FROM sync_runs ORDER BY id DESC LIMIT 1')
      .get();
    const backup = collectBackupStatus(env);

    return reply.send({
      runtime,
      ingestionPaused: env.AAA_INGESTION_PAUSED,
      counts: {
        repositories: repoCount,
        snapshots: snapCount,
      },
      lastSync: lastSync ?? null,
      backup,
    });
  });

  app.get('/api/v1/openapi.json', { preHandler: app.requireOperator }, (_request, reply) => {
    return reply.send({
      openapi: '3.1.0',
      info: {
        title: 'AAA Software Development Standards Dashboard API',
        version: '0.1.0',
        license: { name: 'Apache-2.0' },
      },
      paths: {
        '/healthz': { get: { summary: 'Liveness & SQLite readiness probe' } },
        '/api/v1/portfolio': { get: { summary: 'Portfolio summary, KPIs, and cursor-paginated repo compliance list' } },
        '/api/v1/matrix': { get: { summary: 'N x M compliance heatmap matrix' } },
        '/api/v1/repos/{owner}/{repo}': { get: { summary: 'Detailed repository compliance, advisories, 180d trends, and remediation commands' } },
        '/api/v1/waivers': { get: { summary: 'List waivers' }, post: { summary: 'Create justified compliance waiver' } },
        '/api/v1/standards': { get: { summary: 'Active compliance rule catalog and EOL table' } },
        '/api/v1/sync': { post: { summary: 'Trigger passive read-only GitHub telemetry refresh' } },
        '/api/v1/snapshots/import': { post: { summary: 'Ingest PortfolioSnapshotImportV1 4-pillar snapshot JSON' } },
        '/api/v1/export.csv': { get: { summary: 'Formula-safe RFC 4180 CSV portfolio compliance export' } },
        '/mcp': { post: { summary: 'Scoped read-only MCP JSON-RPC 2.0 server' } },
      },
    });
  });
}
