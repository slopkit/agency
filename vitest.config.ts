import { defineConfig } from 'vitest/config';

export default defineConfig({
  assetsInclude: ['**/*.md'],
  test: {
    include: ['src/**/*.test.ts', 'relay/**/*.test.ts', 'scripts/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    // A busy runner has taken more than the default 5 s for tests that need
    // milliseconds; three merge requests failed on that alone.
    testTimeout: 20_000,
  },
});
