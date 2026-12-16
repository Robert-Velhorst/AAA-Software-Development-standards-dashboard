import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'packages/schema/tests/**/*.test.ts',
      'packages/cli/tests/**/*.test.ts',
      'apps/server/tests/**/*.test.ts',
      'apps/server/tests/**/*.bench.ts',
      'apps/web/tests/**/*.test.{ts,tsx}',
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'json-summary', 'lcov'],
      include: [
        'packages/schema/src/**/*.ts',
        'packages/cli/src/**/*.ts',
        'apps/server/src/**/*.ts',
      ],
      exclude: ['**/*.d.ts', '**/dist/**', 'apps/server/src/scripts/**'],
      thresholds: {
        statements: 80,
        branches: 70,
        functions: 80,
        lines: 80,
      },
    },
  },
});
