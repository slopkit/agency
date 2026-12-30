import { defineConfig } from 'vitest/config';

export default defineConfig({
  assetsInclude: ['**/*.md'],
  resolve: {
    // Rig's session page serves this module at run time; it is not installed.
    alias: {
      '@slopkit/chat/cards': new URL('./src/chat/fake-kit.ts', import.meta.url).pathname,
    },
  },
  test: {
    include: ['src/**/*.test.ts', 'relay/**/*.test.ts', 'scripts/**/*.test.ts'],
    setupFiles: ['./vitest.setup.ts'],
    // A busy runner has taken more than the default 5 s for tests that need
    // milliseconds; three merge requests failed on that alone.
    testTimeout: 20_000,
  },
});
