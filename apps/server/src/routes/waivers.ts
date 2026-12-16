import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { WaiverCreateRequestSchema, redactSecrets } from '@aaa/schema';
import type { SseHub } from '../events/sse.js';

export function registerWaiverRoutes(
  app: FastifyInstance,
  db: Database.Database,
  sse: SseHub,
): void {
  app.get('/api/v1/waivers', { preHandler: app.requireOperator }, (request, reply) => {
    const query = request.query as { status?: string; repo?: string };
    const clauses: string[] = ['1 = 1'];
    const params: unknown[] = [];

    if (query.status && query.status !== 'all') {
      clauses.push('w.status = ?');
      params.push(query.status);
    }
    if (query.repo) {
      clauses.push('r.slug = ?');
      params.push(query.repo);
    }

    const rows = db
      .prepare(
        `SELECT w.id, r.slug AS repoSlug, w.rule_id AS ruleId, w.finding_fingerprint AS findingFingerprint,
                w.exception_type AS exceptionType, w.justification,
                w.compensating_control AS compensatingControl, w.tracking_issue_url AS trackingIssueUrl,
                w.approver, w.status, w.expires_at AS expiresAt, w.created_at AS createdAt
         FROM waivers w
         JOIN repositories r ON r.id = w.repo_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY w.created_at DESC`,
      )
      .all(...params);

    return reply.send({ waivers: rows });
  });

  app.post('/api/v1/waivers', { preHandler: app.requireOperator }, async (request, reply) => {
    const parsed = WaiverCreateRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({
        type: 'https://httpstatuses.com/400',
        title: 'Validation Error',
        status: 400,
        detail: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      });
    }

    const body = parsed.data;
    const repoRow = db
      .prepare('SELECT id FROM repositories WHERE slug = ?')
      .get(body.repoSlug) as { id: number } | undefined;
    if (!repoRow) {
      return reply.code(404).send({
        type: 'https://httpstatuses.com/404',
        title: 'Not Found',
        status: 404,
        detail: `Repository ${body.repoSlug} not found`,
      });
    }

    const approver = request.operatorSession?.operatorId ?? 'operator';
    const expiresAt =
      body.expiresInDays !== null && body.expiresInDays !== undefined
        ? new Date(Date.now() + body.expiresInDays * 86_400_000).toISOString()
        : null;

    const inserted = db
      .prepare(
        `INSERT INTO waivers (
          repo_id, rule_id, finding_fingerprint, exception_type, justification,
          compensating_control, tracking_issue_url, approver, status, expires_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
        RETURNING id, rule_id AS ruleId, finding_fingerprint AS findingFingerprint,
                  exception_type AS exceptionType, justification, compensating_control AS compensatingControl,
                  tracking_issue_url AS trackingIssueUrl, approver, status, expires_at AS expiresAt, created_at AS createdAt`,
      )
      .get(
        repoRow.id,
        body.ruleId,
        body.findingFingerprint ?? null,
        body.exceptionType,
        redactSecrets(body.justification),
        body.compensatingControl ? redactSecrets(body.compensatingControl) : null,
        body.trackingIssueUrl ?? null,
        approver,
        expiresAt,
      ) as Record<string, unknown>;

    // Reflect active waiver on latest snapshot's matching rule verdict immediately
    const latestSnap = db
      .prepare('SELECT id FROM repo_snapshots WHERE repo_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1')
      .get(repoRow.id) as { id: number } | undefined;
    if (latestSnap) {
      db.prepare(
        `UPDATE rule_evaluations
         SET status = 'waived'
         WHERE snapshot_id = ? AND rule_id = ? AND raw_status IN ('fail', 'warn')`,
      ).run(latestSnap.id, body.ruleId);

      // Recompute weighted overall score from rule_evaluations of latest snapshot
      const evals = db
        .prepare('SELECT status, weight FROM rule_evaluations WHERE snapshot_id = ?')
        .all(latestSnap.id) as Array<{ status: string; weight: number }>;
      let totalW = 0;
      let earnedW = 0;
      for (const e of evals) {
        if (e.status === 'na' || e.status === 'insufficient_scope') continue;
        totalW += e.weight;
        earnedW += e.status === 'pass' || e.status === 'waived' ? e.weight : e.status === 'warn' ? e.weight * 0.5 : 0;
      }
      const adjustedScore = totalW > 0 ? Math.round((earnedW / totalW) * 100) : 100;
      const newTier = adjustedScore >= 85 ? 'green' : adjustedScore >= 60 ? 'amber' : 'red';
      db.prepare('UPDATE repositories SET latest_score = ?, latest_tier = ? WHERE id = ?').run(
        adjustedScore,
        newTier,
        repoRow.id,
      );
      db.prepare('UPDATE repo_snapshots SET overall_score = ? WHERE id = ?').run(adjustedScore, latestSnap.id);
    }

    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'waiver_created', ?, 'ok', ?)`,
    ).run(approver, body.repoSlug, `rule=${body.ruleId} type=${body.exceptionType}`);

    sse.broadcast('waiver.changed', { repoSlug: body.repoSlug, ruleId: body.ruleId, action: 'created' });
    return reply.code(201).send({ repoSlug: body.repoSlug, ...inserted });
  });

  app.delete('/api/v1/waivers/:id', { preHandler: app.requireOperator }, async (request, reply) => {
    const idNum = Number((request.params as { id: string }).id);
    const existing = db
      .prepare(
        `SELECT w.id, w.repo_id, r.slug AS repoSlug, w.rule_id AS ruleId, w.status
         FROM waivers w JOIN repositories r ON r.id = w.repo_id WHERE w.id = ?`,
      )
      .get(idNum) as { id: number; repo_id: number; repoSlug: string; ruleId: string; status: string } | undefined;

    if (!existing) {
      return reply.code(404).send({
        type: 'https://httpstatuses.com/404',
        title: 'Not Found',
        status: 404,
        detail: `Waiver ${idNum} not found`,
      });
    }

    const actor = request.operatorSession?.operatorId ?? 'operator';
    db.prepare("UPDATE waivers SET status = 'revoked', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?").run(
      idNum,
    );

    const latestSnap = db
      .prepare('SELECT id FROM repo_snapshots WHERE repo_id = ? ORDER BY captured_at DESC, id DESC LIMIT 1')
      .get(existing.repo_id) as { id: number } | undefined;
    if (latestSnap) {
      db.prepare(
        `UPDATE rule_evaluations SET status = raw_status WHERE snapshot_id = ? AND rule_id = ?`,
      ).run(latestSnap.id, existing.ruleId);

      const evals = db
        .prepare('SELECT status, weight FROM rule_evaluations WHERE snapshot_id = ?')
        .all(latestSnap.id) as Array<{ status: string; weight: number }>;
      let totalW = 0;
      let earnedW = 0;
      for (const e of evals) {
        if (e.status === 'na' || e.status === 'insufficient_scope') continue;
        totalW += e.weight;
        earnedW += e.status === 'pass' || e.status === 'waived' ? e.weight : e.status === 'warn' ? e.weight * 0.5 : 0;
      }
      const adjustedScore = totalW > 0 ? Math.round((earnedW / totalW) * 100) : 100;
      const newTier = adjustedScore >= 85 ? 'green' : adjustedScore >= 60 ? 'amber' : 'red';
      db.prepare('UPDATE repositories SET latest_score = ?, latest_tier = ? WHERE id = ?').run(
        adjustedScore,
        newTier,
        existing.repo_id,
      );
      db.prepare('UPDATE repo_snapshots SET overall_score = ? WHERE id = ?').run(adjustedScore, latestSnap.id);
    }

    db.prepare(
      `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
       VALUES (?, 'waiver_revoked', ?, 'ok', ?)`,
    ).run(actor, existing.repoSlug, `rule=${existing.ruleId} waiverId=${idNum}`);

    sse.broadcast('waiver.changed', { repoSlug: existing.repoSlug, ruleId: existing.ruleId, action: 'revoked' });
    return { revoked: true, id: idNum };
  });
}
