#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { redactSecrets } from '@aaa/schema';
import { buildAaaServer } from '@aaa/server/app';
import { openSqliteDatabase } from '@aaa/server/db';
import { loadAppEnv } from '@aaa/server/env';
import { runMigrations } from '@aaa/server/migrate';
import { ingestPortfolioSnapshot } from '@aaa/server/snapshot';
import { runPortfolioSync, seedSyntheticPortfolioIfEmpty } from '@aaa/server/sync';
import { TargetRegistry } from '@aaa/server/targets';

async function main(): Promise<void> {
  const [, , cmd, ...args] = process.argv;

  switch (cmd) {
    case 'dev:synthetic': {
      process.env['AAA_ENV'] = 'synthetic';
      process.env['AAA_DEMO_MODE'] = 'true';
      const ctx = await buildAaaServer({ enableScheduler: true });
      await ctx.app.listen({ host: ctx.env.AAA_HOST, port: ctx.env.AAA_PORT });
      process.stdout.write(
        `AAA synthetic sandbox server listening at http://${ctx.env.AAA_HOST}:${ctx.env.AAA_PORT}\n`,
      );
      return;
    }

    case 'seed:synthetic': {
      const env = loadAppEnv({ ...process.env, AAA_ENV: 'synthetic' });
      const db = openSqliteDatabase({ dbPath: env.AAA_DB_PATH });
      runMigrations(db);
      const seeded = seedSyntheticPortfolioIfEmpty(db);
      db.close();
      process.stdout.write(
        JSON.stringify({ seeded, dbPath: env.AAA_DB_PATH }) + '\n',
      );
      return;
    }

    case 'sync:once': {
      const env = loadAppEnv();
      const db = openSqliteDatabase({ dbPath: env.AAA_DB_PATH });
      runMigrations(db);
      const registry = new TargetRegistry(env);
      const slugFlagIdx = args.indexOf('--slug');
      const onlySlug = slugFlagIdx >= 0 ? args[slugFlagIdx + 1] : undefined;
      const result = await runPortfolioSync({
        db,
        env,
        registry,
        triggerType: 'cli',
        ...(onlySlug ? { onlySlug } : {}),
      });
      db.close();
      process.stdout.write(JSON.stringify(result, null, 2) + '\n');
      if (result.status === 'failed') process.exit(1);
      return;
    }

    case 'import:snapshot': {
      const fileArg = args[0];
      if (!fileArg) {
        process.stderr.write('Usage: aaa-cli import:snapshot <path-to-snapshot.json>\n');
        process.exit(1);
      }
      const env = loadAppEnv();
      const db = openSqliteDatabase({ dbPath: env.AAA_DB_PATH });
      runMigrations(db);
      const rawJson = JSON.parse(readFileSync(resolve(fileArg), 'utf8')) as unknown;
      const summary = ingestPortfolioSnapshot(db, rawJson, 'aaa-cli');
      db.close();
      process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
      return;
    }

    default:
      process.stdout.write(
        [
          'aaa-cli — AAA Standards Dashboard Administration CLI (passive / read-only)',
          '',
          'Commands:',
          '  dev:synthetic                  Start local synthetic sandbox HTTP server',
          '  seed:synthetic                 Seed 25-repo synthetic portfolio into SQLite WAL',
          '  sync:once [--slug owner/repo]  Run one bounded read-only GitHub collection sweep',
          '  import:snapshot <file.json>    Import PortfolioSnapshotImportV1 JSON snapshot',
        ].join('\n') + '\n',
      );
      if (cmd && cmd !== '--help' && cmd !== '-h') {
        process.exit(1);
      }
  }
}

main().catch((err: unknown) => {
  process.stderr.write(`${redactSecrets(err instanceof Error ? err.message : String(err))}\n`);
  process.exit(1);
});
