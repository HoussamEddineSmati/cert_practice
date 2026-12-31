import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Password hashes are deliberately slow, and several times slower on a small CI runner with every file at once.
    testTimeout: 90_000,
    hookTimeout: 30_000,
    globalSetup: ['test/global-setup.ts'],
    projects: [
      { extends: true, test: { name: 'sqlite', include: ['test/**/*.test.ts'] } },
      {
        // The same repositories and API on the hosted driver; see test/driver.ts.
        extends: true,
        test: {
          name: 'libsql',
          include: [
            'test/{account,account-mail,accounts,api,bank,concurrency,exam-rules,google,hosted-bank,limits,mail}.test.ts',
            'test/{plans,public,public-mode,schema7,security,seeding,study,two-factor}.test.ts',
          ],
          env: { TEST_DRIVER: 'libsql' },
        },
      },
    ],
  },
});
