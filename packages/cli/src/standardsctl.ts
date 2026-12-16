#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadDefaultStandardsCatalog, redactSecrets, type RuleEvaluationResult } from '@aaa/schema';
import { openSqliteDatabase } from '@aaa/server/db';
import { loadAppEnv } from '@aaa/server/env';
import { evaluateRepoCompliance } from '@aaa/server/eval';
import { buildComplianceBundleJson, buildPortfolioCsvExport } from '@aaa/server/exports';
import { runMigrations } from '@aaa/server/migrate';
import { collectLocalDirectoryTelemetry } from './localScanner.js';

function getArgValue(args: string[], flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function toSarif(repoSlug: string, results: RuleEvaluationResult[]): Record<string, unknown> {
  const nonPass = results.filter((r) => r.status === 'fail' || r.status === 'warn');
  return {
    $schema: 'https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'standardsctl',
            version: '0.1.0',
            informationUri: 'https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard',
            rules: results.map((r) => ({
              id: r.ruleId,
              shortDescription: { text: `${r.ruleId} (${r.pillar})` },
            })),
          },
        },
        results: nonPass.map((r) => ({
          ruleId: r.ruleId,
          level: r.status === 'fail' && (r.severity === 'critical' || r.severity === 'high') ? 'error' : 'warning',
          message: { text: `[${repoSlug}] ${r.message} | Fix: ${r.remediationHint ?? ''}` },
          locations: [
            {
              physicalLocation: {
                artifactLocation: { uri: 'README.md' },
              },
            },
          ],
        })),
      },
    ],
  };
}

function toMarkdownPrReport(
  slug: string,
  score: number,
  tier: string,
  stageCode: string,
  results: RuleEvaluationResult[],
): string {
  const lines = [
    `## AAA Compliance Report — \`${slug}\``,
    '',
    `- **Score:** **${score}%** | **Tier:** \`${tier.toUpperCase()}\` | **Stage:** \`${stageCode}\``,
    '',
    '| Rule | Pillar | Severity | Verdict | Details |',
    '|---|---|---|---|---|',
    ...results.map(
      (r) =>
        `| \`${r.ruleId}\` | ${r.pillar} | ${r.severity} | **${r.status.toUpperCase()}** | ${r.message.replace(/\|/g, '\\|')} |`,
    ),
  ];
  return lines.join('\n');
}

export async function runStandardsCtl(argv: string[]): Promise<number> {
  const [cmd, ...args] = argv;

  switch (cmd) {
    case 'check-repo':
    case 'check-pr': {
      const targetPath = getArgValue(args, '--path') ?? '.';
      const format = getArgValue(args, '--format') ?? (cmd === 'check-pr' ? 'markdown' : 'json');
      const slug = getArgValue(args, '--slug');
      const minScore = Number(getArgValue(args, '--min-score') ?? 0);

      const telemetry = collectLocalDirectoryTelemetry(targetPath, slug);
      const catalog = loadDefaultStandardsCatalog();
      const evaluation = evaluateRepoCompliance(telemetry, catalog);

      if (format === 'sarif') {
        process.stdout.write(JSON.stringify(toSarif(telemetry.slug, evaluation.results), null, 2) + '\n');
      } else if (format === 'markdown') {
        process.stdout.write(
          toMarkdownPrReport(
            telemetry.slug,
            evaluation.overallScore,
            evaluation.tier,
            evaluation.stageCode,
            evaluation.results,
          ) + '\n',
        );
      } else {
        process.stdout.write(JSON.stringify({ telemetry, evaluation }, null, 2) + '\n');
      }

      if (evaluation.overallScore < minScore) {
        process.stderr.write(
          `Compliance score ${evaluation.overallScore}% is below required threshold ${minScore}%\n`,
        );
        return 1;
      }
      return 0;
    }

    case 'gates': {
      const targetPath = getArgValue(args, '--path') ?? '.';
      const telemetry = collectLocalDirectoryTelemetry(targetPath);
      const catalog = loadDefaultStandardsCatalog();
      const evaluation = evaluateRepoCompliance(telemetry, catalog);
      process.stdout.write(
        JSON.stringify(
          {
            slug: telemetry.slug,
            stageCode: evaluation.stageCode,
            maturityStage: evaluation.maturityStage,
            overallScore: evaluation.overallScore,
            featureCompletenessPct: evaluation.featureCompletenessPct,
          },
          null,
          2,
        ) + '\n',
      );
      return 0;
    }

    case 'status': {
      const url = getArgValue(args, '--url') ?? 'http://127.0.0.1:8080';
      const resp = await fetch(`${url.replace(/\/+$/, '')}/healthz`);
      const text = await resp.text();
      process.stdout.write(text + '\n');
      return resp.ok ? 0 : 1;
    }

    case 'export': {
      const format = getArgValue(args, '--format') ?? 'csv';
      const dbPath = getArgValue(args, '--db');
      const env = loadAppEnv(dbPath ? { ...process.env, AAA_DB_PATH: dbPath } : process.env);
      const db = openSqliteDatabase({ dbPath: env.AAA_DB_PATH });
      runMigrations(db);
      if (format === 'json') {
        process.stdout.write(JSON.stringify(buildComplianceBundleJson(db), null, 2) + '\n');
      } else {
        process.stdout.write(buildPortfolioCsvExport(db));
      }
      db.close();
      return 0;
    }

    default:
      process.stdout.write(
        [
          'standardsctl — AAA Zero-Network / Passive PR & Local Compliance Inspector',
          '',
          'Commands:',
          '  check-repo [--path .] [--format json|markdown|sarif] [--min-score N]',
          '  check-pr   [--path .] [--format markdown|sarif|json] [--min-score N]',
          '  gates      [--path .]',
          '  status     [--url http://127.0.0.1:8080]',
          '  export     [--db path.sqlite] [--format csv|json]',
        ].join('\n') + '\n',
      );
      return cmd && cmd !== '--help' && cmd !== '-h' ? 1 : 0;
  }
}

function isDirectCliRun(): boolean {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  try {
    return pathToFileURL(realpathSync(resolve(argv1))).href === import.meta.url;
  } catch {
    return false;
  }
}

if (isDirectCliRun()) {
  runStandardsCtl(process.argv.slice(2))
    .then((code) => {
      if (code !== 0) process.exit(code);
    })
    .catch((err: unknown) => {
      process.stderr.write(`${redactSecrets(err instanceof Error ? err.message : String(err))}\n`);
      process.exit(1);
    });
}
