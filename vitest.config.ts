import { defineConfig } from 'vitest/config';

export default defineConfig({
  assetsInclude: ['**/*.md'],
  test: {
    include: ['src/**/*.test.ts', 'relay/**/*.test.ts', 'scripts/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
  },
});
