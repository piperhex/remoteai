import { mergeConfig } from 'vite';
import desktop from './vite.config';

export default mergeConfig(desktop, {
  cacheDir: '../../.codex-tmp/lan-parity/images-vite-cache',
  optimizeDeps: { entries: ['e2e/hosted-images-harness.html'] },
  server: { watch: null, hmr: false, allowedHosts: ['lan-images.test'] },
});
