import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { getActivePolicyCatalog } from '../analytics/standardsPolicyEditor.js';
import { buildComplianceBundleJson, buildPortfolioCsvExport } from '../exports/exportService.js';

const SavedViewSchema = z.object({
  name: z.string().trim().min(1).max(60),
  query: z.record(z.string(), z.unknown()),
});

function buildWeakEtag(parts: Array<string | number | null>): string {
  const hash = createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);
  return `W/"${hash}"`;
}

export function registerPortfolioRoutes(app: FastifyInstance, db: Database.Database): void {
  app.get('/api/v1/portfolio', { preHandler: app.requireOperator }, async (request, reply) => {
    const query = request.query as {
      tier?: string;
      category?: string;
      visibility?: string;
      hosting?: string;
      q?: string;
      limit?: string;
      cursor?: string;
    };

    const maxUpdatedRow = db
      .prepare('SELECT MAX(updated_at) AS max_upd, COUNT(*) AS total FROM repositories WHERE enabled = 1')
      .get() as { max_upd: string | null; total: number };
    const etag = buildWeakEtag([
      maxUpdatedRow.max_upd,
      maxUpdatedRow.total,
      query.tier ?? '',
      query.category ?? '',
      query.visibility ?? '',
      query.hosting ?? '',
      query.q ?? '',
      query.cursor ?? '',
      query.limit ?? '',
    ]);

    if (request.headers['if-none-match'] === etag) {
      return reply.code(304).send();
    }
    void reply.header('ETag', etag);

    const whereClauses: string[] = ['r.enabled = 1'];
    const params: unknown[] = [];
    if (query.tier && query.tier !== 'all') {
      whereClauses.push('r.latest_tier = ?');
      params.push(query.tier);
    }
    if (query.category && query.category !== 'all') {
      whereClauses.push('r.repo_category = ?');
      params.push(query.category);
    }
    if (query.visibility && query.visibility !== 'all') {
      whereClauses.push('r.visibility = ?');
      params.push(query.visibility);
    }
    if (query.hosting && query.hosting !== 'all') {
      whereClauses.push('r.expected_hosting = ?');
      params.push(query.hosting);
    }
    if (query.q && query.q.trim().length > 0) {
      whereClauses.push('(LOWER(r.slug) LIKE ? OR LOWER(r.display_name) LIKE ?)');
      const term = `%${query.q.trim().toLowerCase()}%`;
      params.push(term, term);
    }

    const offset = query.cursor ? Math.max(0, Number.parseInt(query.cursor, 10) || 0) : 0;
    const limit = Math.min(200, Math.max(1, Number.parseInt(query.limit ?? '100', 10) || 100));

    const sql = `
      SELECT r.id, r.slug, r.display_name AS displayName, r.visibility, r.repo_category AS repoCategory,
             r.default_branch AS defaultBranch, r.expected_hosting AS expectedHosting,
             r.last_synced_at AS lastSyncedAt, r.last_sync_status AS lastSyncStatus, r.last_sync_error AS lastSyncError,
             COALESCE(r.latest_score, 0) AS latestScore, COALESCE(r.raw_score, 0) AS rawScore,
             r.latest_tier AS latestTier, r.latest_stage_code AS stageCode, r.latest_maturity_stage AS maturityStage,
             COALESCE(rs.ci_score, 0) AS ciScore, COALESCE(rs.security_score, 0) AS securityScore,
             COALESCE(rs.docs_license_score, 0) AS docsLicenseScore, COALESCE(rs.deployment_score, 0) AS deploymentScore,
             rs.ci_pass_rate_20 AS ciPassRate20,
             COALESCE(rs.open_advisories_critical, 0) AS openAdvisoriesCritical,
             COALESCE(rs.open_advisories_high, 0) AS openAdvisoriesHigh,
             COALESCE(rs.open_advisories_medium, 0) AS openAdvisoriesMedium,
             COALESCE(rs.open_advisories_low, 0) AS openAdvisoriesLow,
             rs.spdx_license AS spdxLicense,
             COALESCE(rs.branch_protected, 'unknown') AS branchProtected,
             COALESCE(rs.unlabeled_roadmap_issues, 0) AS unlabeledRoadmapIssues,
             COALESCE(rs.has_vercel_drift, 0) AS hasVercelDriftInt,
             COALESCE(rs.worktree_state, 'unknown') AS worktreeState,
             (SELECT COUNT(*) FROM waivers w WHERE w.repo_id = r.id AND w.status = 'active') AS activeWaivers,
             (SELECT fp.confirmed_layers FROM four_pillar_audits fp WHERE fp.repo_id = r.id ORDER BY fp.imported_at DESC, fp.id DESC LIMIT 1) AS fpConfirmed,
             (SELECT fp.needed_layers FROM four_pillar_audits fp WHERE fp.repo_id = r.id ORDER BY fp.imported_at DESC, fp.id DESC LIMIT 1) AS fpNeeded
      FROM repositories r
      LEFT JOIN repo_snapshots rs ON rs.id = (
        SELECT id FROM repo_snapshots s2 WHERE s2.repo_id = r.id ORDER BY s2.captured_at DESC, s2.id DESC LIMIT 1
      )
      WHERE ${whereClauses.join(' AND ')}
      ORDER BY r.latest_score ASC, r.slug ASC
      LIMIT ? OFFSET ?
    `;

    const rawRows = db.prepare(sql).all(...params, limit, offset) as Array<Record<string, unknown>>;
    const staleCutoffMs = Date.now() - 2 * 3_600_000;

    const items = rawRows.map((row) => {
      const syncedIso = row['lastSyncedAt'] as string | null;
      const isStale = !syncedIso || Date.parse(syncedIso) < staleCutoffMs;
      return {
        ...row,
        hasVercelDrift: Boolean(row['hasVercelDriftInt']),
        isStale,
      };
    });

    const kpiRow = db
      .prepare(
        `SELECT COUNT(*) AS totalRepos,
                ROUND(AVG(latest_score), 1) AS meanScore,
                SUM(CASE WHEN latest_tier = 'green' THEN 1 ELSE 0 END) AS greenCount,
                SUM(CASE WHEN latest_tier = 'amber' THEN 1 ELSE 0 END) AS amberCount,
                SUM(CASE WHEN latest_tier = 'red' THEN 1 ELSE 0 END) AS redCount,
                SUM(CASE WHEN latest_tier = 'unknown' THEN 1 ELSE 0 END) AS unknownCount
         FROM repositories WHERE enabled = 1`,
      )
      .get() as Record<string, number | null>;

    const extraKpi = db
      .prepare(
        `SELECT COALESCE(SUM(rs.open_advisories_critical), 0) AS criticalAdvisories,
                COALESCE(SUM(rs.unlabeled_roadmap_issues), 0) AS unlabeledRoadmapIssues,
                COALESCE(SUM(rs.has_vercel_drift), 0) AS vercelDriftCount
         FROM repo_snapshots rs
         WHERE rs.id IN (SELECT MAX(id) FROM repo_snapshots GROUP BY repo_id)`,
      )
      .get() as Record<string, number>;

    const activeWaiversTotal = (
      db.prepare("SELECT COUNT(*) AS c FROM waivers WHERE status = 'active'").get() as { c: number }
    ).c;

    return {
      items,
      nextCursor: items.length === limit ? String(offset + limit) : null,
      kpis: {
        ...kpiRow,
        ...extraKpi,
        activeWaiversTotal,
      },
    };
  });

  app.get('/api/v1/matrix', { preHandler: app.requireOperator }, async (request, reply) => {
    const activePolicy = getActivePolicyCatalog(db);
    const maxSnapRow = db
      .prepare('SELECT MAX(id) AS max_id, COUNT(*) AS cnt FROM repo_snapshots')
      .get() as { max_id: number | null; cnt: number };
    const etag = buildWeakEtag([maxSnapRow.max_id, maxSnapRow.cnt, activePolicy.versionLabel]);
    if (request.headers['if-none-match'] === etag) {
      return reply.code(304).send();
    }
    void reply.header('ETag', etag);

    const repos = db
      .prepare(
        `SELECT id, slug, display_name AS displayName, latest_score AS latestScore,
                latest_tier AS latestTier, repo_category AS repoCategory, latest_stage_code AS stageCode
         FROM repositories WHERE enabled = 1 ORDER BY latest_score ASC, slug ASC`,
      )
      .all() as Array<{
      id: number;
      slug: string;
      displayName: string;
      latestScore: number | null;
      latestTier: string;
      repoCategory: string;
      stageCode: string;
    }>;

    const evalRows = db
      .prepare(
        `SELECT r.slug, re.rule_id AS ruleId, re.pillar, re.severity, re.status, re.raw_status AS rawStatus,
                re.message, re.remediation_hint AS remediationHint, re.remediation_command AS remediationCommand
         FROM rule_evaluations re
         JOIN repo_snapshots rs ON rs.id = re.snapshot_id
         JOIN repositories r ON r.id = rs.repo_id
         WHERE rs.id IN (SELECT MAX(id) FROM repo_snapshots GROUP BY repo_id)
           AND r.enabled = 1`,
      )
      .all() as Array<{
      slug: string;
      ruleId: string;
      pillar: string;
      severity: string;
      status: string;
      rawStatus: string;
      message: string;
      remediationHint: string | null;
      remediationCommand: string | null;
    }>;

    const cells: Record<string, Record<string, (typeof evalRows)[number]>> = {};
    for (const r of evalRows) {
      const repoBucket = cells[r.slug] ?? {};
      repoBucket[r.ruleId] = r;
      cells[r.slug] = repoBucket;
    }

    return {
      policyVersion: activePolicy.versionLabel,
      rules: activePolicy.catalog.rules.map((rule) => ({
        ruleId: rule.rule_id,
        pillar: rule.pillar,
        layer: rule.layer,
        title: rule.title,
        severity: rule.severity,
        weight: rule.weight,
      })),
      repos,
      cells,
    };
  });

  app.get('/api/v1/views', { preHandler: app.requireOperator }, (request, reply) => {
    const operatorId = request.operatorSession?.operatorId ?? 'operator';
    const rows = db
      .prepare('SELECT id, name, query_json, created_at FROM saved_views WHERE operator_id = ? ORDER BY name ASC')
      .all(operatorId) as Array<{ id: number; name: string; query_json: string; created_at: string }>;
    return reply.send({
      views: rows.map((r) => ({
        id: r.id,
        name: r.name,
        query: JSON.parse(r.query_json) as Record<string, unknown>,
        createdAt: r.created_at,
      })),
    });
  });

  app.post('/api/v1/views', { preHandler: app.requireOperator }, (request, reply) => {
    const parsed = SavedViewSchema.parse(request.body);
    const operatorId = request.operatorSession?.operatorId ?? 'operator';
    const row = db
      .prepare(
        `INSERT INTO saved_views (operator_id, name, query_json)
         VALUES (?, ?, ?)
         ON CONFLICT(operator_id, name) DO UPDATE SET
           query_json = excluded.query_json,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         RETURNING id, name, query_json, created_at`,
      )
      .get(operatorId, parsed.name, JSON.stringify(parsed.query)) as {
      id: number;
      name: string;
      query_json: string;
      created_at: string;
    };
    return reply.send({
      id: row.id,
      name: row.name,
      query: JSON.parse(row.query_json) as Record<string, unknown>,
      createdAt: row.created_at,
    });
  });

  app.delete('/api/v1/views/:id', { preHandler: app.requireOperator }, (request, reply) => {
    const params = request.params as { id: string };
    const operatorId = request.operatorSession?.operatorId ?? 'operator';
    const res = db
      .prepare('DELETE FROM saved_views WHERE id = ? AND operator_id = ?')
      .run(Number(params.id), operatorId);
    return reply.send({ deleted: res.changes > 0 });
  });

  app.get('/api/v1/export.csv', { preHandler: app.requireOperator }, async (_request, reply) => {
    const csv = buildPortfolioCsvExport(db);
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="aaa-portfolio-compliance.csv"')
      .send(csv);
  });

  app.get('/api/v1/export.json', { preHandler: app.requireOperator }, async (_request, reply) => {
    const bundle = buildComplianceBundleJson(db);
    return reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', 'attachment; filename="aaa-compliance-evidence-bundle.json"')
      .send(bundle);
  });
}
