import { defineConfig, mergeConfig } from 'vite';
import base from './vite.config';

export default mergeConfig(base, defineConfig({
  plugins: [{ name: 'hosted-download-fixture', transformIndexHtml(html, context) {
    return context.originalUrl?.includes('hosted')
      ? html.replace('<head>', '<head><meta name="codex-switch-runtime" content="hosted">') : html;
  } }],
  server: { port: 1567, allowedHosts: ['remoteai-http.test'], proxy: {
    '/__codex_switch__': { target: 'http://127.0.0.1:18337', changeOrigin: false },
  } },
}));
