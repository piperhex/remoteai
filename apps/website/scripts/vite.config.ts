import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { basePath, siteUrl } from './site.config.mjs';
import { workspaceI18nAlias } from '../../../scripts/workspaceI18nAlias';

export default defineConfig(({ isSsrBuild }) => ({
  plugins: [react(), {
    name: 'tour-captions',
    configureServer(server) {
      server.middlewares.use(basePath + 'media/', async (request, response, next) => {
        const match = request.url?.match(/^\/tour-([a-z]+)\.vtt$/);
        if (!match) return next();
        try {
          const { isLanguage } = await server.ssrLoadModule('/src/lib/site.ts');
          if (!isLanguage(match[1])) return next();
          const { captions } = await server.ssrLoadModule('/src/lib/tour.ts');
          response.setHeader('Content-Type', 'text/vtt; charset=utf-8');
          response.end(captions(match[1]));
        } catch (error) {
          next(error);
        }
      });
    },
  }],
  base: basePath,
  resolve: { alias: [workspaceI18nAlias], dedupe: ['react', 'react-dom'] },
  ssr: { noExternal: ['@remoteai/i18n'] },
  define: { __SITE_URL__: JSON.stringify(siteUrl) },
  server: { host: '127.0.0.1', port: 4175, strictPort: true },
  preview: { port: 4175, strictPort: true },
  build: {
    // Only the client build copies the optimized public assets.
    copyPublicDir: !isSsrBuild,
    manifest: !isSsrBuild,
    rollupOptions: {
      output: {
        entryFileNames: isSsrBuild ? 'entry-server.js' : 'assets/[name]-[hash].js',
        // Keep the framework cacheable when the product pages or translations change.
        manualChunks: isSsrBuild ? undefined : id => id.includes('/node_modules/') ? 'vendor' : undefined,
      },
    },
  },
}));
