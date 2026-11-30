import { mergeConfig } from 'vite';
import desktop from './vite.config';

export default mergeConfig(desktop, {
  cacheDir: '../../.codex-tmp/lan-parity/notifications-vite-cache',
  optimizeDeps: { entries: ['e2e/hosted-notifications-harness.html'] },
  server: { watch: null, hmr: false, allowedHosts: ['lan-notifications.test'] },
});
