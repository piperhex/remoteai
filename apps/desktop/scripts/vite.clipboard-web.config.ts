import { defineConfig, mergeConfig } from 'vite';
import webConfig from '../../web/scripts/vite.config';
import { workspaceI18nAlias } from './workspaceI18nAlias';

export default defineConfig(environment => mergeConfig(webConfig(environment), {
  resolve: { alias: [workspaceI18nAlias] }, server: { watch: null, hmr: false, allowedHosts: ['lan-clipboard.test'] },
}));
