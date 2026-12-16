import type Database from 'better-sqlite3';
import { z } from 'zod';
import { redactSecrets } from '@aaa/schema';

const AlertChannelCreateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  channelType: z.enum(['slack', 'teams', 'webhook', 'email']),
  endpointUrl: z.url(),
  minSeverity: z.enum(['critical', 'high', 'medium', 'low']).default('high'),
  cooldownMinutes: z.number().int().min(5).max(1440).default(60),
});

export interface AlertChannelRecord {
  id: number;
  name: string;
  channelType: 'slack' | 'teams' | 'webhook' | 'email';
  endpointUrlMasked: string;
  minSeverity: 'critical' | 'high' | 'medium' | 'low';
  cooldownMinutes: number;
  enabled: boolean;
  createdAt: string;
}

function maskEndpointUrl(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const tail = u.pathname.length > 6 ? `***${u.pathname.slice(-4)}` : '/***';
    return `${u.protocol}//${u.host}${tail}`;
  } catch {
    return '***masked***';
  }
}

function assertSafeWebhookTarget(rawUrl: string, allowLoopbackForTests = false): void {
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase();
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  if (u.protocol !== 'https:' && !(allowLoopbackForTests && isLoopback)) {
    throw new Error('Alert webhook endpoints must use https://');
  }
  if (!(allowLoopbackForTests && isLoopback)) {
    if (
      isLoopback ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      host.startsWith('169.254.')
    ) {
      throw new Error(`SSRF Guard: private/link-local webhook host rejected (${host})`);
    }
  }
}

export function listAlertChannels(db: Database.Database): AlertChannelRecord[] {
  const rows = db
    .prepare(
      `SELECT id, name, channel_type, endpoint_url_masked, min_severity, cooldown_minutes, enabled, created_at
       FROM alert_channels ORDER BY id ASC`,
    )
    .all() as Array<{
    id: number;
    name: string;
    channel_type: AlertChannelRecord['channelType'];
    endpoint_url_masked: string;
    min_severity: AlertChannelRecord['minSeverity'];
    cooldown_minutes: number;
    enabled: number;
    created_at: string;
  }>;

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    channelType: r.channel_type,
    endpointUrlMasked: r.endpoint_url_masked,
    minSeverity: r.min_severity,
    cooldownMinutes: r.cooldown_minutes,
    enabled: r.enabled === 1,
    createdAt: r.created_at,
  }));
}

export function createAlertChannel(
  db: Database.Database,
  rawBody: unknown,
  actor: string,
  allowLoopbackForTests = false,
): AlertChannelRecord {
  const body = AlertChannelCreateSchema.parse(rawBody);
  assertSafeWebhookTarget(body.endpointUrl, allowLoopbackForTests);
  const masked = maskEndpointUrl(body.endpointUrl);

  const res = db
    .prepare(
      `INSERT INTO alert_channels (name, channel_type, endpoint_url_masked, min_severity, cooldown_minutes, enabled)
       VALUES (?, ?, ?, ?, ?, 1)
       RETURNING id, name, channel_type, endpoint_url_masked, min_severity, cooldown_minutes, enabled, created_at`,
    )
    .get(
      redactSecrets(body.name),
      body.channelType,
      masked,
      body.minSeverity,
      body.cooldownMinutes,
    ) as {
    id: number;
    name: string;
    channel_type: AlertChannelRecord['channelType'];
    endpoint_url_masked: string;
    min_severity: AlertChannelRecord['minSeverity'];
    cooldown_minutes: number;
    enabled: number;
    created_at: string;
  };

  db.prepare(
    `INSERT INTO audit_events (actor, action, target_slug, outcome, details)
     VALUES (?, 'alert_channel_create', NULL, 'ok', ?)`,
  ).run(actor, `channel=${res.name} type=${res.channel_type}`);

  return {
    id: res.id,
    name: res.name,
    channelType: res.channel_type,
    endpointUrlMasked: res.endpoint_url_masked,
    minSeverity: res.min_severity,
    cooldownMinutes: res.cooldown_minutes,
    enabled: res.enabled === 1,
    createdAt: res.created_at,
  };
}

export function recordAlertWithCooldown(
  db: Database.Database,
  channelId: number,
  dedupeKey: string,
  severity: 'critical' | 'high' | 'medium' | 'low',
  summary: string,
): { status: 'sent' | 'suppressed' } {
  const ch = db
    .prepare('SELECT cooldown_minutes, enabled FROM alert_channels WHERE id = ?')
    .get(channelId) as { cooldown_minutes: number; enabled: number } | undefined;
  if (!ch || ch.enabled !== 1) {
    return { status: 'suppressed' };
  }

  const cutoff = new Date(Date.now() - ch.cooldown_minutes * 60_000).toISOString();
  const recent = db
    .prepare(
      `SELECT id FROM alert_deliveries
       WHERE channel_id = ? AND dedupe_key = ? AND status = 'sent' AND delivered_at >= ?
       LIMIT 1`,
    )
    .get(channelId, dedupeKey, cutoff) as { id: number } | undefined;

  const status: 'sent' | 'suppressed' = recent ? 'suppressed' : 'sent';
  db.prepare(
    `INSERT INTO alert_deliveries (channel_id, dedupe_key, severity, summary, status)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(channelId, dedupeKey, severity, redactSecrets(summary), status);

  return { status };
}
