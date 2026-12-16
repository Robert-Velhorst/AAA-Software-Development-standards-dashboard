import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env['AAA_E2E_PORT'] ?? '4173');
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './apps/web/e2e',
  fullyParallel: false,
  forbidOnly: Boolean(process.env['CI']),
  retries: process.env['CI'] ? 1 : 0,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop-1440',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
      },
    },
    {
      name: 'mobile-375',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 375, height: 812 },
      },
    },
  ],
  webServer: {
    command: `node apps/server/dist/index.js`,
    url: `${baseURL}/api/healthz`,
    reuseExistingServer: !process.env['CI'],
    timeout: 30_000,
    env: {
      AAA_ENV: 'synthetic',
      AAA_DEMO_MODE: 'true',
      AAA_PORT: String(port),
      AAA_HOST: '127.0.0.1',
      AAA_DB_PATH: './.local-dev/aaa-e2e.sqlite',
      NODE_ENV: 'test',
    },
  },
});
