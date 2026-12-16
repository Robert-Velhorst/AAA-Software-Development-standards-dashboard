import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type Database from 'better-sqlite3';
import type { AppEnv } from '../config/env.js';
import type { TargetRegistry } from '../config/targets.js';
import type { SseHub } from '../events/sse.js';
import { commitLegacyImport, previewLegacyImport, rollbackLegacyImport } from '../imports/legacyParser.js';
import { ingestPortfolioSnapshot, ingestWorktreeParity } from '../imports/snapshot.js';
import { verifyScopedBearerToken } from '../plugins/security.js';
import { runPortfolioSync } from '../sync/runner.js';

export function registerSyncRoutes(
  app: FastifyInstance,
  deps: {
    db: Database.Database;
    env: AppEnv;
    registry: TargetRegistry;
    sse: SseHub;
  },
): void {
  const { db, env, registry, sse } = deps;

  async function requireOperatorOrImportToken(
    request: FastifyRequest,
    reply: FastifyReply,
  ): Promise<void> {
    if (
      verifyScopedBearerToken(request.headers.authorization, env.AAA_SNAPSHOT_IMPORT_TOKEN_HASH)
    ) {
      return;
    }
    await app.requireOperator(request, reply);
  }

  app.post('/api/v1/sync', { preHandler: app.requireOperator }, async (request) => {
    const body = (request.body as { slug?: string } | undefined) ?? {};
    const result = await runPortfolioSync({
      db,
      env,
      registry,
      triggerType: 'manual',
      ...(body.slug ? { onlySlug: body.slug } : {}),
      emitter: sse,
      allowLoopbackForTests: env.AAA_ENV !== 'production',
    });
    return result;
  });

  app.get('/api/v1/sync/runs', { preHandler: app.requireOperator }, (_request, reply) => {
    const runs = db
      .prepare(
        `SELECT id, trigger_type AS triggerType, started_at AS startedAt, finished_at AS finishedAt,
                status, repos_targeted AS reposTargeted, repos_succeeded AS reposSucceeded,
                repos_failed AS reposFailed, rate_limit_remaining AS rateLimitRemaining, notes
         FROM sync_runs ORDER BY id DESC LIMIT 30`,
      )
      .all();

    const errors = db
      .prepare(
        `SELECT slug, last_sync_status AS lastSyncStatus, last_sync_error AS lastSyncError,
                consecutive_errors AS consecutiveErrors, last_synced_at AS lastSyncedAt
         FROM repositories WHERE enabled = 1 AND (consecutive_errors > 0 OR last_sync_status != 'ok')
         ORDER BY consecutive_errors DESC`,
      )
      .all();

    return reply.send({
      ingestionPaused: env.AAA_INGESTION_PAUSED,
      runs,
      quarantinedRepos: errors,
    });
  });

  app.get('/api/v1/events', { preHandler: app.requireOperator }, async (request, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    const added = sse.addClient(reply);
    if (!added) {
      reply.raw.write('event: error\ndata: {"detail":"SSE client cap reached"}\n\n');
      reply.raw.end();
      return reply;
    }
    reply.raw.write(`event: connected\ndata: ${JSON.stringify({ timestamp: new Date().toISOString() })}\n\n`);
    request.raw.on('close', () => {
      // SseHub tracks raw socket close automatically
    });
    return reply;
  });

  app.post('/api/v1/targets/reload', { preHandler: app.requireOperator }, async (request, reply) => {
    const actor = request.operatorSession?.operatorId ?? 'operator';
    const res = registry.reload();
    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'targets_reload', NULL, ?, ?)`,
    ).run(actor, res.reloaded ? 'ok' : 'error', res.error ?? `count=${registry.getTargets().length}`);
    if (!res.reloaded) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Target Reload Failed',
        status: 400,
        detail: res.error ?? 'Unable to reload targets',
      });
    }
    return { reloaded: true, totalTargets: registry.getTargets().length };
  });

  app.post(
    '/api/v1/snapshots/import',
    { preHandler: requireOperatorOrImportToken },
    async (request, reply) => {
      const actor = request.operatorSession?.operatorId ?? 'snapshot-token';
      try {
        const summary = ingestPortfolioSnapshot(db, request.body, actor);
        sse.broadcast('snapshot.imported', { accepted: summary.accepted, sourceTool: summary.sourceTool });
        return summary;
      } catch (err) {
        return reply.code(400).send({
          type: 'https://httpstatuses.com/400',
          title: 'Invalid Snapshot Payload',
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post(
    '/api/v1/worktree/report',
    { preHandler: requireOperatorOrImportToken },
    async (request, reply) => {
      const actor = request.operatorSession?.operatorId ?? 'worktree-token';
      try {
        const payload = ingestWorktreeParity(db, request.body, actor);
        sse.broadcast('worktree.updated', { repoSlug: payload.repoSlug, dirtyFileCount: payload.dirtyFileCount });
        return payload;
      } catch (err) {
        return reply.code(400).send({
          type: 'https://httpstatuses.com/400',
          title: 'Invalid Worktree Payload',
          status: 400,
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    },
  );

  app.post('/api/v1/imports/preview', { preHandler: app.requireOperator }, async (request, reply) => {
    const actor = request.operatorSession?.operatorId ?? 'operator';
    try {
      if (request.isMultipart()) {
        const filePart = await request.file();
        if (!filePart) {
          return await reply.code(400).send({
            type: 'https://httpstatuses.com/400',
            title: 'Bad Request',
            status: 400,
            detail: 'Multipart file upload is missing',
          });
        }
        const buf = await filePart.toBuffer();
        const lowerName = filePart.filename.toLowerCase();
        const format: 'csv' | 'json' | 'xlsx' = lowerName.endsWith('.xlsx')
          ? 'xlsx'
          : lowerName.endsWith('.json')
            ? 'json'
            : 'csv';
        return previewLegacyImport({
          db,
          filename: filePart.filename,
          format,
          content: buf,
          actor,
        });
      }

      const body = request.body as { filename?: string; format?: 'csv' | 'json'; contentText?: string } | undefined;
      if (!body?.contentText || !body.format) {
        return await reply.code(400).send({
          type: 'https://httpstatuses.com/400',
          title: 'Bad Request',
          status: 400,
          detail: 'Provide either multipart file or { filename, format, contentText }',
        });
      }
      return previewLegacyImport({
        db,
        filename: body.filename ?? `upload.${body.format}`,
        format: body.format,
        content: Buffer.from(body.contentText, 'utf8'),
        actor,
      });
    } catch (err) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Import Preview Failed',
        status: 400,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/v1/imports/:batchId/commit', { preHandler: app.requireOperator }, async (request, reply) => {
    const { batchId } = request.params as { batchId: string };
    const actor = request.operatorSession?.operatorId ?? 'operator';
    try {
      return commitLegacyImport(db, batchId, actor);
    } catch (err) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Import Commit Failed',
        status: 400,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/v1/imports/:batchId/rollback', { preHandler: app.requireOperator }, async (request, reply) => {
    const { batchId } = request.params as { batchId: string };
    const actor = request.operatorSession?.operatorId ?? 'operator';
    try {
      return rollbackLegacyImport(db, batchId, actor);
    } catch (err) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Import Rollback Failed',
        status: 400,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  // Encapsulated GitHub Webhook route verifying raw HMAC SHA-256 bytes
  void app.register((webhookApp, _opts, done) => {
    webhookApp.addContentTypeParser('application/json', { parseAs: 'buffer' }, (_req, body, parseDone) => {
      parseDone(null, body);
    });

    webhookApp.post('/api/v1/webhooks/github', (request, reply) => {
      if (!env.AAA_GITHUB_WEBHOOK_SECRET) {
        return reply.code(503).send({
          type: 'https://httpstatuses.com/503',
          title: 'Webhook Secret Unconfigured',
          status: 503,
          detail: 'AAA_GITHUB_WEBHOOK_SECRET is not set',
        });
      }

      const rawBuf = Buffer.isBuffer(request.body)
        ? request.body
        : Buffer.from(typeof request.body === 'string' ? request.body : JSON.stringify(request.body ?? {}));

      const sigHeader = request.headers['x-hub-signature-256'];
      const sigStr = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
      if (!sigStr || !sigStr.startsWith('sha256=')) {
        return reply.code(401).send({ error: 'Missing X-Hub-Signature-256 header' });
      }

      const expectedHex = createHmac('sha256', env.AAA_GITHUB_WEBHOOK_SECRET).update(rawBuf).digest('hex');
      const providedHex = sigStr.slice(7).toLowerCase();
      const expectedBuf = Buffer.from(expectedHex, 'utf8');
      const providedBuf = Buffer.from(providedHex, 'utf8');
      if (expectedBuf.length !== providedBuf.length || !timingSafeEqual(expectedBuf, providedBuf)) {
        return reply.code(401).send({ error: 'Invalid webhook HMAC signature' });
      }

      const deliveryId = String(request.headers['x-github-delivery'] ?? '');
      const eventName = String(request.headers['x-github-event'] ?? 'unknown');
      if (deliveryId) {
        const dup = db
          .prepare('SELECT delivery_id FROM webhook_deliveries WHERE delivery_id = ?')
          .get(deliveryId);
        if (dup) {
          return reply.send({ accepted: true, deduplicated: true, deliveryId });
        }
      }

      const payload = JSON.parse(rawBuf.toString('utf8')) as {
        repository?: { full_name?: string };
      };
      const repoSlug = payload.repository?.full_name ?? null;
      if (deliveryId) {
        db.prepare(
          'INSERT INTO webhook_deliveries (delivery_id, event_name, repo_slug) VALUES (?, ?, ?)',
        ).run(deliveryId, eventName, repoSlug);
      }

      if (repoSlug && registry.hasSlug(repoSlug)) {
        void runPortfolioSync({
          db,
          env,
          registry,
          triggerType: 'webhook',
          onlySlug: repoSlug,
          emitter: sse,
          allowLoopbackForTests: env.AAA_ENV !== 'production',
        }).catch(() => undefined);
      }

      return reply.code(202).send({ accepted: true, deduplicated: false, deliveryId, eventName, repoSlug });
    });

    done();
  });
}
