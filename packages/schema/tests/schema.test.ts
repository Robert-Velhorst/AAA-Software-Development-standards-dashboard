import { describe, expect, it } from 'vitest';
import {
  PortfolioSnapshotImportV1Schema,
  StageCodeSchema,
  WaiverCreateRequestSchema,
  generateSyntheticPortfolio,
  loadDefaultStandardsCatalog,
  loadEolCatalog,
  parseStandardsCatalogYaml,
  redactSecrets,
  redactUnknown,
  sanitizeCsvCell,
  toFormulaSafeCsv,
} from '../src/index.js';

describe('@aaa/schema contracts & sanitization', () => {
  it('loads and validates default-rules.yaml and eol-catalog.json', () => {
    const catalog = loadDefaultStandardsCatalog();
    expect(catalog.schema_version).toBe('1.0');
    expect(catalog.rules.length).toBeGreaterThanOrEqual(13);
    expect(catalog.rules.some((r) => r.rule_id === 'CI-001')).toBe(true);
    expect(catalog.rules.some((r) => r.rule_id === 'P1-GO-01')).toBe(true);

    const eol = loadEolCatalog();
    expect(eol.spdx_apache2_compatible).toContain('Apache-2.0');
    expect(eol.spdx_incompatible).toContain('GPL-3.0-only');
  });

  it('rejects malformed rules YAML and invalid stage codes', () => {
    expect(() => parseStandardsCatalogYaml('schema_version: "2.0"\nrules: []')).toThrow();
    expect(StageCodeSchema.safeParse('S0').success).toBe(true);
    expect(StageCodeSchema.safeParse('S99').success).toBe(false);
  });

  it('validates PortfolioSnapshotImportV1 and rejects out-of-range counts', () => {
    const [first] = generateSyntheticPortfolio(1, 5);
    expect(first).toBeDefined();
    if (!first) return;
    const valid = PortfolioSnapshotImportV1Schema.safeParse({
      schema_version: '1.0',
      source_tool: 'portfolio-audit-cli',
      generated_at: '2026-12-16T00:00:00Z',
      repositories: [first.snapshot21],
    });
    expect(valid.success).toBe(true);

    const invalid = PortfolioSnapshotImportV1Schema.safeParse({
      schema_version: '1.0',
      source_tool: 'portfolio-audit-cli',
      generated_at: '2026-12-16T00:00:00Z',
      repositories: [
        {
          ...first.snapshot21,
          four_pillar: {
            ...first.snapshot21.four_pillar,
            confirmed_layers: 25,
          },
        },
      ],
    });
    expect(invalid.success).toBe(false);

    const overflowNa = PortfolioSnapshotImportV1Schema.safeParse({
      schema_version: '1.0',
      source_tool: 'portfolio-audit-cli',
      generated_at: '2026-12-16T00:00:00Z',
      repositories: [
        {
          ...first.snapshot21,
          four_pillar: {
            ...first.snapshot21.four_pillar,
            needed_layers: 15,
            confirmed_layers: 10,
            na_layers: 10,
          },
        },
      ],
    });
    expect(overflowNa.success).toBe(false);
  });

  it('enforces waiver bounds and justification requirements', () => {
    const ok = WaiverCreateRequestSchema.safeParse({
      repoSlug: 'example-org/example-repo-a',
      ruleId: 'SEC-001',
      exceptionType: 'risk_accepted',
      justification: 'Upstream patch pending release window verification.',
      expiresInDays: 30,
    });
    expect(ok.success).toBe(true);

    const permanentRisk = WaiverCreateRequestSchema.safeParse({
      repoSlug: 'example-org/example-repo-a',
      ruleId: 'SEC-001',
      exceptionType: 'risk_accepted',
      justification: 'Should fail without expiration.',
      expiresInDays: null,
    });
    expect(permanentRisk.success).toBe(false);

    const missingCompensating = WaiverCreateRequestSchema.safeParse({
      repoSlug: 'example-org/example-repo-a',
      ruleId: 'SEC-001',
      exceptionType: 'compensating_control',
      justification: 'Missing compensating control note.',
      expiresInDays: 14,
    });
    expect(missingCompensating.success).toBe(false);
  });

  it('emits identical sanitized synthetic portfolios deterministically', () => {
    const a = generateSyntheticPortfolio(25, 30);
    const b = generateSyntheticPortfolio(25, 30);
    expect(a).toEqual(b);
    expect(a.every((item) => item.telemetry.slug.startsWith('example-org/'))).toBe(true);
    const serialized = JSON.stringify(a);
    expect(serialized).not.toMatch(/ghp_[A-Za-z0-9]{10,}/);
    expect(serialized).not.toContain('192.168.');
  });

  it('redacts tokens and neutralizes CSV formula injection prefixes', () => {
    const scrubbed = redactSecrets('Bearer secretToken12345 and ghp_synthetic123456789xyz');
    expect(scrubbed).not.toContain('secretToken12345');
    expect(scrubbed).not.toContain('ghp_synthetic123456789xyz');

    expect(sanitizeCsvCell('=1+1')).toBe('"\'=1+1"');
    expect(sanitizeCsvCell('   =HYPERLINK("x")')).toBe('"\'   =HYPERLINK(""x"")"');
    expect(sanitizeCsvCell('+cmd')).toBe('"\'+cmd"');
    expect(sanitizeCsvCell('-2+3')).toBe('"\'-2+3"');
    expect(sanitizeCsvCell('@SUM(1,2)')).toBe('"\'@SUM(1,2)"');
    const csv = toFormulaSafeCsv(['repo', 'note'], [['example-org/a', '=1+1']]);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain('"\'=1+1"');

    const obj = redactUnknown({
      password: 'top',
      items: [['ghs', 'synthetic1234567890'].join('_'), { authorization: 'Bearer abcdef123456', safe: 42, flag: false }],
    }) as Record<string, unknown>;
    expect(obj['password']).toBe('[REDACTED]');
    expect(sanitizeCsvCell(null)).toBe('""');
    expect(sanitizeCsvCell(42)).toBe('"42"');
  });
});
