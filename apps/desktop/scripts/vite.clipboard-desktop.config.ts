import { mergeConfig } from 'vite';
import desktopConfig from './vite.config';

// Other coordinated tasks share this checkout. Their edits must not reload an in-progress gesture test.
export default mergeConfig(desktopConfig, {
  server: { watch: null, hmr: false, allowedHosts: ['lan-clipboard.test'] },
});
