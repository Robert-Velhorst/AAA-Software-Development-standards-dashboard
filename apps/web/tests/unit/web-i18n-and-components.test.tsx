// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PortfolioMatrix } from '../../src/components/PortfolioMatrix';
import { TrendSparkline } from '../../src/components/TrendSparkline';
import enJson from '../../src/i18n/en.json';
import nlJson from '../../src/i18n/nl.json';
import { clearSwrCache, getCachedValue, setCachedValue } from '../../src/lib/swrCache';

function collectFlatKeys(obj: Record<string, unknown>, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [k, v] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      keys.push(...collectFlatKeys(v as Record<string, unknown>, path));
    } else {
      keys.push(path);
    }
  }
  return keys.sort();
}

describe('@aaa/web i18n, SWR Cache & Accessible Components', () => {
  it('enforces exact 100% EN/NL translation key parity', () => {
    const enKeys = collectFlatKeys(enJson);
    const nlKeys = collectFlatKeys(nlJson);
    expect(enKeys).toEqual(nlKeys);
    expect(enKeys.length).toBeGreaterThan(15);
  });

  it('stores and retrieves SWR cache entries', () => {
    clearSwrCache();
    setCachedValue('/api/v1/portfolio', { count: 25 });
    const hit = getCachedValue('/api/v1/portfolio', 5000);
    expect((hit.value as { count: number } | null)?.count).toBe(25);
    expect(hit.isStale).toBe(false);
  });

  it('renders PortfolioMatrix and TrendSparkline with accessible roles', () => {
    render(
      <>
        <TrendSparkline
          points={[
            { capturedAt: '2026-12-01T00:00:00Z', overallScore: 80 },
            { capturedAt: '2026-12-16T00:00:00Z', overallScore: 95 },
          ]}
        />
        <PortfolioMatrix
          rules={[{ ruleId: 'CI-001', pillar: 'ci', title: 'CI Active', severity: 'high' }]}
          repos={[{ slug: 'example-org/app', latestScore: 95, latestTier: 'green', stageCode: 'S8' }]}
          cells={{
            'example-org/app': {
              'CI-001': {
                slug: 'example-org/app',
                ruleId: 'CI-001',
                pillar: 'ci',
                severity: 'high',
                status: 'pass',
                rawStatus: 'pass',
                message: 'Active workflow',
                remediationHint: null,
                remediationCommand: null,
              },
            },
          }}
          onSelectCell={() => undefined}
          onOpenRepo={() => undefined}
        />
      </>,
    );

    expect(screen.getByRole('img', { name: /latest 95%/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /example-org\/app CI-001: pass/i })).toBeInTheDocument();
  });
});
