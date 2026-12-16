import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { loadEolCatalog } from '@aaa/schema';
import { z } from 'zod';
import { createAlertChannel, listAlertChannels, recordAlertWithCooldown } from '../alerts/notifier.js';
import { computeCrossRepoClusters } from '../analytics/crossRepoFingerprints.js';
import { buildEolAndLicenseLedger } from '../analytics/eolLicenseLedger.js';
import {
  dryRunPolicyYaml,
  getActivePolicyCatalog,
  publishPolicyRevision,
} from '../analytics/standardsPolicyEditor.js';
import { computeThreeWayReconciliation } from '../analytics/threeWayReconciler.js';
import { buildPortfolioTopologyGraph } from '../analytics/topologyGraph.js';
import { generateWeeklyDigest, listWeeklyDigests } from '../analytics/weeklyDigestAggregator.js';
import type { AppEnv } from '../config/env.js';
import { handleReadOnlyMcpRpc } from '../mcp/readOnlyMcp.js';
import { verifyScopedBearerToken } from '../plugins/security.js';

const PolicyBodySchema = z.object({
  versionLabel: z.string().trim().min(1).max(40).default('custom-revision'),
  rulesYaml: z.string().min(20).max(200_000),
});

const AlertTestBodySchema = z.object({
  channelId: z.coerce.number().int().positive(),
  dedupeKey: z.string().trim().min(1).max(120).optional(),
});

export function registerAnalyticsRoutes(
  app: FastifyInstance,
  deps: { db: Database.Database; env: AppEnv },
): void {
  const { db, env } = deps;

  app.get('/api/v1/standards', { preHandler: app.requireOperator }, (_request, reply) => {
    const active = getActivePolicyCatalog(db);
    const revisions = db
      .prepare('SELECT id, version_label AS versionLabel, published_by AS publishedBy, created_at AS createdAt FROM policy_revisions ORDER BY id DESC LIMIT 20')
      .all();
    return reply.send({
      versionLabel: active.versionLabel,
      catalog: active.catalog,
      rulesYaml: active.rulesYaml,
      revisions,
      eolCatalog: loadEolCatalog(),
    });
  });

  app.post('/api/v1/standards/dry-run', { preHandler: app.requireOperator }, (request, reply) => {
    const parsed = PolicyBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Invalid Policy Payload',
        status: 400,
        detail: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }
    try {
      const dryRunResult = dryRunPolicyYaml(db, parsed.data.rulesYaml);
      return reply.code(200).type('application/json; charset=utf-8').send({ ...dryRunResult });
    } catch (err) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Invalid YAML Policy',
        status: 400,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/v1/standards/publish', { preHandler: app.requireOperator }, (request, reply) => {
    const parsed = PolicyBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Invalid Policy Payload',
        status: 400,
        detail: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }
    const actor = request.operatorSession?.operatorId ?? 'operator';
    try {
      const published = publishPolicyRevision(
        db,
        parsed.data.versionLabel,
        parsed.data.rulesYaml,
        actor,
      );
      return reply.code(200).type('application/json; charset=utf-8').send({ ...published });
    } catch (err) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Policy Publish Failed',
        status: 400,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.get('/api/v1/analytics/digest', { preHandler: app.requireOperator }, (_request, reply) => {
    const digests = listWeeklyDigests(db);
    const current = digests[0] ?? generateWeeklyDigest(db);
    return reply.send({ current, history: digests });
  });

  app.post('/api/v1/analytics/digest/generate', { preHandler: app.requireOperator }, (_request, reply) => {
    return reply.send(generateWeeklyDigest(db));
  });

  app.get('/api/v1/analytics/reconcile', { preHandler: app.requireOperator }, (_request, reply) => {
    const rows = computeThreeWayReconciliation(db);
    return reply.send({
      alignedCount: rows.filter((r) => r.reconciledStatus === 'aligned').length,
      driftCount: rows.filter((r) => r.reconciledStatus === 'drift_detected').length,
      repositories: rows,
    });
  });

  app.get('/api/v1/analytics/reuse', { preHandler: app.requireOperator }, (_request, reply) => {
    return reply.send(computeCrossRepoClusters(db));
  });

  app.get('/api/v1/analytics/topology', { preHandler: app.requireOperator }, (_request, reply) => {
    return reply.send(buildPortfolioTopologyGraph(db));
  });

  app.get('/api/v1/analytics/supply-chain', { preHandler: app.requireOperator }, (_request, reply) => {
    return reply.send(buildEolAndLicenseLedger(db));
  });

  app.get('/api/v1/analytics/fleet-ci', { preHandler: app.requireOperator }, (_request, reply) => {
    const rows = db
      .prepare(
        `SELECT r.slug, ma.workflows_json
         FROM repo_metadata_artifacts ma
         JOIN repositories r ON r.id = ma.repo_id
         WHERE r.enabled = 1
         ORDER BY r.slug ASC`,
      )
      .all() as Array<{ slug: string; workflows_json: string }>;

    const workflows: Array<Record<string, unknown>> = [];
    for (const row of rows) {
      try {
        const list = JSON.parse(row.workflows_json) as Array<Record<string, unknown>>;
        for (const item of list) {
          workflows.push({ repoSlug: row.slug, ...item });
        }
      } catch {
        // Ignore malformed JSON
      }
    }
    return reply.send({ workflows });
  });

  app.get('/api/v1/alerts', { preHandler: app.requireOperator }, (_request, reply) => {
    const channels = listAlertChannels(db);
    const recentDeliveries = db
      .prepare(
        `SELECT d.id, c.name AS channelName, d.dedupe_key AS dedupeKey, d.severity,
                d.summary, d.status, d.delivered_at AS deliveredAt
         FROM alert_deliveries d JOIN alert_channels c ON c.id = d.channel_id
         ORDER BY d.delivered_at DESC LIMIT 50`,
      )
      .all();
    return reply.send({ channels, recentDeliveries });
  });

  app.post('/api/v1/alerts/channels', { preHandler: app.requireOperator }, (request, reply) => {
    const actor = request.operatorSession?.operatorId ?? 'operator';
    try {
      const ch = createAlertChannel(db, request.body, actor, env.AAA_ENV !== 'production');
      return reply.code(201).send(ch);
    } catch (err) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Invalid Alert Channel',
        status: 400,
        detail: err instanceof Error ? err.message : String(err),
      });
    }
  });

  app.post('/api/v1/alerts/test', { preHandler: app.requireOperator }, (request, reply) => {
    const parsed = AlertTestBodySchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Invalid Alert Test Payload',
        status: 400,
        detail: parsed.error.issues.map((i) => i.message).join('; '),
      });
    }
    const delivery = recordAlertWithCooldown(
      db,
      parsed.data.channelId,
      parsed.data.dedupeKey ?? 'manual-test-alert',
      'high',
      'Synthetic test alert from AAA Standards Dashboard',
    );
    return reply.code(200).type('application/json; charset=utf-8').send({ status: delivery.status });
  });

  app.get('/api/v1/audit-events', { preHandler: app.requireOperator }, (_request, reply) => {
    const events = db
      .prepare(
        `SELECT id, actor, action, target_slug AS targetSlug, outcome, details, occurred_at AS occurredAt
         FROM audit_events ORDER BY id DESC LIMIT 100`,
      )
      .all();
    return reply.send({ events });
  });

  // Read-only MCP HTTP JSON-RPC 2.0 endpoint (bearer token or active operator session in non-prod)
  app.post('/mcp', async (request, reply) => {
    const tokenOk = verifyScopedBearerToken(request.headers.authorization, env.AAA_MCP_TOKEN_HASH);
    if (!tokenOk) {
      if (env.AAA_ENV === 'production') {
        return reply.code(401).send({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32001, message: 'Scoped MCP Bearer token required' },
        });
      }
      await app.requireOperator(request, reply);
      if (reply.sent) return;
    }

    return handleReadOnlyMcpRpc(db, request.body);
  });
}
