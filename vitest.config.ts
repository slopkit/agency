import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['src/mod.test.ts', 'src/agent/**', 'node_modules'],
  },
});
