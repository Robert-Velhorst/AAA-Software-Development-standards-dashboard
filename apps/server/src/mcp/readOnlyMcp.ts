import type Database from 'better-sqlite3';
import { z } from 'zod';
import { getActivePolicyCatalog } from '../analytics/standardsPolicyEditor.js';

const JsonRpcRequestSchema = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number(), z.null()]).optional(),
  method: z.string().min(1),
  params: z.record(z.string(), z.unknown()).optional(),
});

const MCP_TOOLS = [
  {
    name: 'aaa_get_portfolio_summary',
    description: 'Read-only portfolio compliance summary across tracked repositories',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'aaa_get_repo_compliance',
    description: 'Read-only compliance breakdown and rule evaluations for a single repository slug',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' } },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'aaa_list_remediations',
    description: 'List active fail/warn findings with deterministic copyable remediation commands',
    inputSchema: {
      type: 'object',
      properties: { slug: { type: 'string' } },
      additionalProperties: false,
    },
  },
  {
    name: 'aaa_explain_rule',
    description: 'Explain a rule ID from the active AAA compliance catalog',
    inputSchema: {
      type: 'object',
      properties: { ruleId: { type: 'string' } },
      required: ['ruleId'],
      additionalProperties: false,
    },
  },
] as const;

export function handleReadOnlyMcpRpc(db: Database.Database, rawBody: unknown): Record<string, unknown> {
  const parsed = JsonRpcRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
    };
  }
  const req = parsed.data;
  const id = req.id ?? null;

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'aaa-standards-readonly-mcp', version: '0.1.0' },
      },
    };
  }

  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } };
  }

  if (req.method !== 'tools/call') {
    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Method not found or prohibited (read-only server): ${req.method}` },
    };
  }

  const toolName = typeof req.params?.['name'] === 'string' ? req.params['name'] : '';
  const args = (req.params?.['arguments'] as Record<string, unknown> | undefined) ?? {};

  switch (toolName) {
    case 'aaa_get_portfolio_summary': {
      const counts = db
        .prepare(
          `SELECT latest_tier AS tier, COUNT(*) AS cnt, ROUND(AVG(latest_score), 1) AS avgScore
           FROM repositories WHERE enabled = 1 GROUP BY latest_tier`,
        )
        .all();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ tiers: counts }, null, 2) }],
        },
      };
    }

    case 'aaa_get_repo_compliance': {
      const slug = typeof args['slug'] === 'string' ? args['slug'] : '';
      const repo = db
        .prepare(
          `SELECT slug, latest_score, latest_tier, latest_stage_code, latest_maturity_stage, last_synced_at
           FROM repositories WHERE slug = ?`,
        )
        .get(slug);
      if (!repo) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown repository slug: ${slug}` },
        };
      }
      const evals = db
        .prepare(
          `SELECT re.rule_id, re.pillar, re.severity, re.status, re.message, re.remediation_command
           FROM rule_evaluations re
           JOIN repo_snapshots rs ON rs.id = re.snapshot_id
           JOIN repositories r ON r.id = rs.repo_id
           WHERE r.slug = ?
           ORDER BY rs.captured_at DESC, rs.id DESC
           LIMIT 50`,
        )
        .all(slug);
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ repo, evaluations: evals }, null, 2) }],
        },
      };
    }

    case 'aaa_list_remediations': {
      const slug = typeof args['slug'] === 'string' ? args['slug'] : null;
      const rows = slug
        ? db
            .prepare(
              `SELECT r.slug, re.rule_id, re.severity, re.status, re.remediation_hint, re.remediation_command
               FROM rule_evaluations re
               JOIN repo_snapshots rs ON rs.id = re.snapshot_id
               JOIN repositories r ON r.id = rs.repo_id
               WHERE r.slug = ? AND rs.id IN (SELECT MAX(id) FROM repo_snapshots GROUP BY repo_id)
                 AND re.status IN ('fail', 'warn')`,
            )
            .all(slug)
        : db
            .prepare(
              `SELECT r.slug, re.rule_id, re.severity, re.status, re.remediation_hint, re.remediation_command
               FROM rule_evaluations re
               JOIN repo_snapshots rs ON rs.id = re.snapshot_id
               JOIN repositories r ON r.id = rs.repo_id
               WHERE rs.id IN (SELECT MAX(id) FROM repo_snapshots GROUP BY repo_id)
                 AND re.status IN ('fail', 'warn')
               LIMIT 100`,
            )
            .all();
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ remediations: rows }, null, 2) }],
        },
      };
    }

    case 'aaa_explain_rule': {
      const ruleId = typeof args['ruleId'] === 'string' ? args['ruleId'] : '';
      const active = getActivePolicyCatalog(db);
      const found = active.catalog.rules.find((r) => r.rule_id === ruleId);
      if (!found) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: `Unknown ruleId: ${ruleId}` },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(found, null, 2) }],
        },
      };
    }

    default:
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Unknown read-only MCP tool: ${toolName}` },
      };
  }
}
