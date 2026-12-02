import { defineConfig } from 'vite';
import config from './vite.config';

export default defineConfig({
  ...config,
  build: { ...config.build, outDir: '../../.codex-tmp/browser-annotation-dist', emptyOutDir: true,
    rollupOptions: { input: 'e2e/browser-annotation-native-harness.html' } },
});
