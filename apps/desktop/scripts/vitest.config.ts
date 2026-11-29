import { configDefaults, defineConfig, mergeConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import viteConfig from './vite.config';
import { ciTimeoutRetry } from './testing/timeoutRetry';

export default mergeConfig(viteConfig, defineConfig({
  test: {
    retry: process.env.CI ? ciTimeoutRetry : 0,
    ...(process.env.CI ? { runner: './scripts/testing/TimeoutEvidenceRunner.ts' } : {}),
    // Each worker transforms the large desktop/shared module graph. Unbounded
    // workers on developer machines cause memory pressure and import timeouts.
    maxWorkers: Math.min(2, availableParallelism()),
    setupFiles: ['../../shared/localization/testLocale.ts', './scripts/testing/browserEnvironment.ts'],
    exclude: [...configDefaults.exclude, '**/.codex-tmp/**', '**/target/**', '**/dist/**'],
  },
}));
