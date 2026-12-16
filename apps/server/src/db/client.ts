import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export interface SqliteConnectionOptions {
  dbPath: string;
}

export function openSqliteDatabase(options: SqliteConnectionOptions): Database.Database {
  if (options.dbPath !== ':memory:') {
    mkdirSync(dirname(options.dbPath), { recursive: true });
  }
  const db = new Database(options.dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('synchronous = NORMAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  db.pragma('mmap_size = 268435456');
  db.pragma('cache_size = -64000');
  return db;
}

export function checkpointWal(db: Database.Database): void {
  db.pragma('wal_checkpoint(TRUNCATE)');
}

export function pruneRetention(db: Database.Database, retentionDays = 180): {
  expiredSessionsDeleted: number;
  oldSyncRunsDeleted: number;
} {
  const nowIso = new Date().toISOString();
  const sessRes = db
    .prepare('DELETE FROM operator_sessions WHERE expires_at < ?')
    .run(nowIso);
  const cutoff = new Date(Date.now() - retentionDays * 86_400_000).toISOString();
  const syncRes = db
    .prepare("DELETE FROM sync_runs WHERE started_at < ? AND status != 'running'")
    .run(cutoff);
  return {
    expiredSessionsDeleted: sessRes.changes,
    oldSyncRunsDeleted: syncRes.changes,
  };
}
