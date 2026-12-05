import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@world/shared': resolve(__dirname, 'packages/shared/src/index.ts'),
      '@world/agent-sdk': resolve(__dirname, 'packages/agent-sdk/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/tests/**/*.test.ts', 'apps/*/tests/**/*.test.ts'],
    environment: 'node',
    globals: false,
    testTimeout: 15000,
  },
});
