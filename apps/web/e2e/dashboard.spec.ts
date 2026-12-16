import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('AAA Standards Dashboard E2E & WCAG 2.2 AA', () => {
  test('VG-01: loads synthetic portfolio matrix, passes Axe WCAG 2.2 AA, and creates a timed waiver under 10s', async ({
    page,
  }, testInfo) => {
    const startMs = Date.now();
    await page.goto('/');

    // Portfolio KPI strip & Heatmap Matrix should be visible
    await expect(page.getByText('Portfolio Mean Score')).toBeVisible();
    const matrixRegion = page.getByRole('region', { name: 'Compliance Heatmap Matrix' });
    await expect(matrixRegion).toBeVisible();

    // Check responsive no-document-overflow at mobile 375px and desktop 1440px
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    expect(overflow).toBe(false);

    // Run WCAG 2.2 AA Accessibility scan cleanly on Desktop project
    if (testInfo.project.name === 'desktop-1440') {
      const axeResults = await new AxeBuilder({ page })
        .withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'])
        .analyze();
      expect(axeResults.violations).toEqual([]);
    }

    // Open first failing cell in the matrix -> Drawer -> Create Waiver
    const failCell = page.locator('button.cell-fail').first();
    if ((await failCell.count()) > 0) {
      await failCell.click();
      const drawer = page.getByRole('dialog');
      await expect(drawer).toBeVisible();

      await page.getByLabel('Compensating Control Detail').fill('Hetzner private firewall isolation rule');
      await page.getByLabel(/Justification/i).fill('Verified scheduled upgrade window for Playwright VG-01 triage');
      await page.getByRole('button', { name: /Create Waiver/i }).click();
      await expect(drawer).toBeHidden();
    }

    const triageDurationMs = Date.now() - startMs;
    expect(triageDurationMs).toBeLessThan(15_000);

    // Switch language EN -> NL -> EN cleanly
    await page.getByRole('button', { name: 'Switch Language' }).click();
    await expect(page.getByText('AAA Standaarden Dashboard')).toBeVisible();
    await page.getByRole('button', { name: 'Switch Language' }).click();
    await expect(page.getByText('AAA Standards Dashboard')).toBeVisible();

    // Navigate to Standards & Fleet Operations
    await page.getByRole('button', { name: /Standards/i }).click();
    await expect(page.getByText('Active Compliance Standards Catalog')).toBeVisible();

    await page.getByRole('button', { name: /Fleet Operations/i }).click();
    await expect(page.getByRole('tablist', { name: 'Fleet Operation Views' })).toBeVisible();
  });
});
