import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    testTimeout: 20000,
    globalSetup: ['test/global-setup.ts'],
    projects: [
      { extends: true, test: { name: 'sqlite', include: ['test/**/*.test.ts'] } },
      {
        // The same repositories and API on the hosted driver; see test/driver.ts.
        extends: true,
        test: {
          name: 'libsql',
          include: ['test/{accounts,api,bank,concurrency,exam-rules,google}.test.ts'],
          env: { TEST_DRIVER: 'libsql' },
        },
      },
    ],
  },
});
