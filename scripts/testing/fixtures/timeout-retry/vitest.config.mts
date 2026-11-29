import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { ciTimeoutRetry } from '../../../../apps/desktop/scripts/testing/timeoutRetry';

export default defineConfig({
  root: fileURLToPath(new URL('./', import.meta.url)),
  test: {
    include: ['vitest.fixture.ts'], testTimeout: 150, maxWorkers: 1,
    retry: process.env.CI ? ciTimeoutRetry : 0,
    runner: fileURLToPath(new URL('../../../../apps/desktop/scripts/testing/TimeoutEvidenceRunner.ts', import.meta.url)),
  },
});
