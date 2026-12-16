import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const defaultMigrationsDir = resolve(here, 'migrations');

export interface MigrationRecord {
  filename: string;
  sha256: string;
  applied_at: string;
}

export function runMigrations(
  db: Database.Database,
  migrationsDir: string = defaultMigrationsDir,
): MigrationRecord[] {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      filename TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      applied_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  const existingRows = db
    .prepare('SELECT filename, sha256, applied_at FROM schema_migrations')
    .all() as MigrationRecord[];
  const existingMap = new Map(existingRows.map((r) => [r.filename, r]));

  for (const filename of files) {
    const sql = readFileSync(resolve(migrationsDir, filename), 'utf8');
    const sha256 = createHash('sha256').update(sql, 'utf8').digest('hex');
    const recorded = existingMap.get(filename);
    if (recorded) {
      if (recorded.sha256 !== sha256) {
        throw new Error(
          `Migration checksum mismatch for ${filename}: expected ${recorded.sha256}, found ${sha256}`,
        );
      }
      continue;
    }

    const applyTx = db.transaction(() => {
      db.exec(sql);
      db.prepare('INSERT INTO schema_migrations (filename, sha256) VALUES (?, ?)').run(
        filename,
        sha256,
      );
    });
    applyTx.immediate();
  }

  return db
    .prepare('SELECT filename, sha256, applied_at FROM schema_migrations ORDER BY filename ASC')
    .all() as MigrationRecord[];
}
