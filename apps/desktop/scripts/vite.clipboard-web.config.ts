import { defineConfig, mergeConfig } from 'vite';
import { fileURLToPath } from 'node:url';
import webConfig from '../../web/scripts/vite.config';
import languagePackage from '../../../packages/i18n/package.json';

// Exercise current source changes without mutating the independent Web package's pinned snapshot.
const root = new URL('../../../packages/i18n/', import.meta.url);
const alias = Object.entries(languagePackage.exports).map(([entry, source]) => ({
  find: new RegExp(`^@remoteai/i18n${entry === '.' ? '' : entry.slice(1).replace('.', '\\.').replace('*', '(.*)')}$`),
  replacement: fileURLToPath(new URL(source.replace('*', '$1'), root)),
}));

export default defineConfig(environment => mergeConfig(webConfig(environment), {
  resolve: { alias }, server: { watch: null, hmr: false, allowedHosts: ['lan-clipboard.test'] },
}));
