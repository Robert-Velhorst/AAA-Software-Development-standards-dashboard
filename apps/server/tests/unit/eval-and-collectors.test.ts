import { describe, expect, it } from 'vitest';
import { zipSync, strToU8 } from 'fflate';
import { generateSyntheticPortfolio, loadDefaultStandardsCatalog, redactSecrets } from '@aaa/schema';
import {
  hashPasswordArgon2id,
  hashPasswordScrypt,
  verifyPasswordHash,
} from '../../src/auth/password.js';
import { LoginRateLimiter } from '../../src/auth/session.js';
import { evaluateRepoCompliance } from '../../src/eval/engine.js';
import { assertAllowedOutboundUrl } from '../../src/github/allowlist.js';
import { auditGithubTokenScopes } from '../../src/github/auth.js';
import { auditWorkflowYamlContent, computeFlakeAndDurationStats } from '../../src/github/collectors/ci.js';
import { inspectAgentConfigContent } from '../../src/github/collectors/deployment.js';
import { verifyFeaturesAndTestResultsMarkdown } from '../../src/github/collectors/docs.js';
import { parseCycloneDxComponents, parseSarifFindings } from '../../src/github/collectors/security.js';
import { parseXlsxLiteralRows } from '../../src/imports/legacyParser.js';

describe('Compliance Evaluator & Security Primitives', () => {
  it('evaluates N/A rules, waivers, insufficient_scope, and stage classification accurately', () => {
    const catalog = loadDefaultStandardsCatalog();
    const bundles = generateSyntheticPortfolio(5, 5);
    const greenBundle = bundles[0];
    if (!greenBundle) throw new Error('Expected synthetic bundle');
    const evalGreen = evaluateRepoCompliance(greenBundle.telemetry, catalog);

    expect(evalGreen.tier).toBe('green');
    expect(evalGreen.results.find((r) => r.ruleId === 'P1-GO-01')?.status).toBe('na');
    expect(evalGreen.results.find((r) => r.ruleId === 'P1-PY-01')?.status).toBe('na');

    // Critical vulnerability drops repo to red tier even if docs are clean
    const redCritical = evaluateRepoCompliance(
      { ...greenBundle.telemetry, openAdvisoriesCritical: 1 },
      catalog,
    );
    expect(redCritical.tier).toBe('red');
    expect(redCritical.results.find((r) => r.ruleId === 'SEC-001')?.status).toBe('fail');

    // Active waiver flips fail -> waived without mutating rawStatus
    const waivedEval = evaluateRepoCompliance(
      { ...greenBundle.telemetry, openAdvisoriesCritical: 1 },
      catalog,
      {
        waivers: [
          {
            id: 1,
            repoSlug: greenBundle.telemetry.slug,
            ruleId: 'SEC-001',
            findingFingerprint: null,
            exceptionType: 'compensating_control',
            justification: 'Isolated on internal bridge pending upstream patch release',
            compensatingControl: 'Hetzner private firewall ACL',
            trackingIssueUrl: null,
            approver: 'operator',
            status: 'active',
            expiresAt: new Date(Date.now() + 14 * 86_400_000).toISOString(),
            createdAt: new Date().toISOString(),
          },
        ],
      },
    );
    const sec001 = waivedEval.results.find((r) => r.ruleId === 'SEC-001');
    expect(sec001?.rawStatus).toBe('fail');
    expect(sec001?.status).toBe('waived');
    expect(waivedEval.overallScore).toBeGreaterThan(waivedEval.rawScore);

    // Insufficient scope marks SEC-001/SEC-002 as insufficient_scope
    const scopeEval = evaluateRepoCompliance(greenBundle.telemetry, catalog, {
      securityScopeStatus: 'insufficient_scope',
    });
    expect(scopeEval.results.find((r) => r.ruleId === 'SEC-001')?.status).toBe('insufficient_scope');
  });

  it('enforces outbound SSRF allowlist and audits GitHub token write scopes', () => {
    expect(() =>
      assertAllowedOutboundUrl('https://api.github.com/repos/a/b', ['api.github.com'], false),
    ).not.toThrow();

    expect(() =>
      assertAllowedOutboundUrl('http://169.254.169.254/latest/meta-data', ['api.github.com'], false),
    ).toThrow(/must use https:/);

    expect(() =>
      assertAllowedOutboundUrl('https://169.254.169.254/latest/meta-data', ['api.github.com'], false),
    ).toThrow(/Host not in outbound allowlist|private or loopback/i);

    expect(() =>
      assertAllowedOutboundUrl('https://evil.example.com/hook', ['api.github.com'], false),
    ).toThrow(/allowlist/);

    const riskyScope = auditGithubTokenScopes('repo, workflow');
    expect(riskyScope.readOnlyOk).toBe(false);
    expect(riskyScope.scopes).toContain('repo');

    const publicRepoScope = auditGithubTokenScopes('public_repo');
    expect(publicRepoScope.readOnlyOk).toBe(false);

    const safeScope = auditGithubTokenScopes('read:org, read:project');
    expect(safeScope.readOnlyOk).toBe(true);
  });

  it('audits workflow hygiene, flake index, agent drift, SARIF, CycloneDX, and FEATURES links', () => {
    const wf = auditWorkflowYamlContent(
      '.github/workflows/ci.yml',
      `on:\n  push:\n  pull_request:\njobs:\n  test:\n    runs-on: ubuntu-latest\n`,
    );
    expect(wf.hasConcurrencyCancel).toBe(false);
    expect(wf.hasCache).toBe(false);
    expect(wf.hasDuplicateTriggers).toBe(true);

    const stats = computeFlakeAndDurationStats([
      {
        githubRunId: 1,
        workflowName: 'CI',
        headBranch: 'main',
        conclusion: 'success',
        runAttempt: 2,
        durationMs: 90_000,
        runStartedAt: new Date().toISOString(),
        htmlUrl: 'https://github.com/a/b/actions/runs/1',
      },
      {
        githubRunId: 2,
        workflowName: 'CI',
        headBranch: 'main',
        conclusion: 'failure',
        runAttempt: 1,
        durationMs: 30_000,
        runStartedAt: new Date().toISOString(),
        htmlUrl: 'https://github.com/a/b/actions/runs/2',
      },
    ]);
    expect(stats.passRate20).toBe(50);
    expect(stats.flakeIndex).toBe(50);

    const agentBad = inspectAgentConfigContent(
      'AGENTS.md',
      'Deploy on Vercel with git push --force using ghp_synthetic1234567890abcd',
      true,
    );
    expect(agentBad.length).toBeGreaterThanOrEqual(3);

    const featuresSummary = verifyFeaturesAndTestResultsMarkdown(
      '- ✅ Werkt Engine ([CORE-01](docs/MASTER_PLAN.md))\n- ⬜ Nog te bouwen [Broken](missing.md)\n',
      'HEAD commit abc1234 verified',
      ['docs/MASTER_PLAN.md', 'dev/FEATURES.md'],
      'abc1234999999',
    );
    expect(featuresSummary.workingCount).toBe(1);
    expect(featuresSummary.toBuildCount).toBe(1);
    expect(featuresSummary.brokenRelativeLinks).toEqual(['missing.md']);
    expect(featuresSummary.evidenceFreshness).toBe('current');

    const sarif = parseSarifFindings(
      JSON.stringify({
        runs: [{ tool: { driver: { name: 'semgrep' } }, results: [{ ruleId: 'ts.sqli', level: 'error' }] }],
      }),
      'example-org/app',
    );
    expect(sarif[0]?.severity).toBe('high');

    const sbom = parseCycloneDxComponents(
      JSON.stringify({
        components: [{ name: 'fastify', version: '5.2.1', licenses: [{ license: { id: 'MIT' } }] }],
      }),
    );
    expect(sbom[0]).toEqual({ name: 'fastify', version: '5.2.1', license: 'MIT' });
  });

  it('verifies Argon2id/scrypt hashing, login lockout, secret redaction, and safe OOXML XLSX parsing', async () => {
    const argonHash = await hashPasswordArgon2id('correct-horse-battery-staple');
    expect(await verifyPasswordHash('correct-horse-battery-staple', argonHash)).toBe(true);
    expect(await verifyPasswordHash('wrong-password', argonHash)).toBe(false);

    const scryptHash = hashPasswordScrypt('op-secret');
    expect(await verifyPasswordHash('op-secret', scryptHash)).toBe(true);

    const limiter = new LoginRateLimiter(2, 60_000);
    expect(limiter.recordFailure('1.2.3.4', 'sec').locked).toBe(false);
    expect(limiter.recordFailure('1.2.3.4', 'sec').locked).toBe(true);
    expect(limiter.check('1.2.3.4', 'sec').allowed).toBe(false);
    limiter.reset('1.2.3.4', 'sec');
    expect(limiter.check('1.2.3.4', 'sec').allowed).toBe(true);

    expect(redactSecrets('token=ghp_synthetic0123456789abcdef')).not.toContain('ghp_synthetic');

    // Minimal valid OOXML XLSX using fflate
    const sheetXml = `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>slug</t></is></c><c r="B1" t="inlineStr"><is><t>stage</t></is></c><c r="C1" t="inlineStr"><is><t>score</t></is></c></row>
          <row r="2"><c r="A2" t="inlineStr"><is><t>example-org/example-repo-a</t></is></c><c r="B2" t="inlineStr"><is><t>S8</t></is></c><c r="C2"><v>94</v></c></row>
        </sheetData>
      </worksheet>`;
    const validXlsx = Buffer.from(
      zipSync({
        '[Content_Types].xml': strToU8('<Types/>'),
        'xl/worksheets/sheet1.xml': strToU8(sheetXml),
      }),
    );
    const parsedRows = parseXlsxLiteralRows(validXlsx);
    expect(parsedRows).toEqual([
      { slug: 'example-org/example-repo-a', stageCode: 'S8', overallScore: 94 },
    ]);

    const macroXlsx = Buffer.from(
      zipSync({
        'xl/vbaProject.bin': strToU8('malicious'),
        'xl/worksheets/sheet1.xml': strToU8(sheetXml),
      }),
    );
    expect(() => parseXlsxLiteralRows(macroXlsx)).toThrow(/Macro-enabled/);
  });
});
