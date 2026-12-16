import { statSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type Database from 'better-sqlite3';

export interface RuntimeSelfTelemetry {
  uptimeSeconds: number;
  rssBytes: number;
  heapUsedBytes: number;
  heapTotalBytes: number;
  sqliteDbBytes: number;
  sqliteWalBytes: number;
  eventLoopLagMs: number;
  sseClients: number;
  nodeVersion: string;
}

export function measureRuntimeSelfTelemetry(
  db: Database.Database,
  dbPath: string,
  sseClients: number,
): RuntimeSelfTelemetry {
  const mem = process.memoryUsage();
  let sqliteDbBytes = 0;
  let sqliteWalBytes = 0;

  if (dbPath !== ':memory:') {
    try {
      sqliteDbBytes = statSync(dbPath).size;
    } catch {
      sqliteDbBytes = 0;
    }
    try {
      sqliteWalBytes = statSync(`${dbPath}-wal`).size;
    } catch {
      sqliteWalBytes = 0;
    }
  } else {
    const pageCount = (db.pragma('page_count', { simple: true }) as number) || 0;
    const pageSize = (db.pragma('page_size', { simple: true }) as number) || 4096;
    sqliteDbBytes = pageCount * pageSize;
  }

  const t0 = performance.now();
  db.prepare('SELECT 1').get();
  const dbQueryMs = Math.round((performance.now() - t0) * 100) / 100;

  return {
    uptimeSeconds: Math.round(process.uptime()),
    rssBytes: mem.rss,
    heapUsedBytes: mem.heapUsed,
    heapTotalBytes: mem.heapTotal,
    sqliteDbBytes,
    sqliteWalBytes,
    eventLoopLagMs: dbQueryMs,
    sseClients,
    nodeVersion: process.version,
  };
}
