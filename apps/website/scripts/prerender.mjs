import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { basePath, siteUrl } from './site.config.mjs';

// External React/Ant Design modules must use the same production mode as the client bundle.
process.env.NODE_ENV = 'production';
const {
  render, renderMarkdown, renderReference, renderSitemap, routes, languages, languageTags, pagePath, captions,
} = await import('../.prerender/entry-server.js');

const dist = resolve('dist');
const manifest = JSON.parse(await readFile(resolve(dist, '.vite/manifest.json'), 'utf8'));
const guideModule = manifest['src/pages/Guide.tsx'].file;
const template = await readFile(resolve(dist, 'index.html'), 'utf8');
if (!template.includes('<!--site-head-->') || !template.includes('<!--site-body-->')) {
  throw new Error('The build template is missing prerender placeholders.');
}

function html(route) {
  const result = render(route);
  // Start downloading the search code alongside the main bundle on guide pages only.
  const preload = route.path.startsWith('guide/')
    ? `<link rel="modulepreload" crossorigin href="${basePath}${guideModule}">\n`
    : '';
  return template
    .replace('lang="zh-CN"', `lang="${languageTags[route.language]}"`)
    .replace('<div id="root">', `<div id="root" data-language="${route.language}" data-path="${route.path}">`)
    .replace('<!--site-head-->', () => preload + result.head)
    .replace('<!--site-body-->', () => result.body);
}

for (const route of routes) {
  const directory = resolve(dist, route.outputPath);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'index.html'), html(route));
  await writeFile(resolve(directory, 'index.md'), renderMarkdown(route));
}
for (const language of languages) {
  const directory = resolve(dist, pagePath(language));
  const { index, full } = renderReference(language);
  await writeFile(resolve(directory, 'llms.txt'), index);
  await writeFile(resolve(directory, 'llms-full.txt'), full);
  await writeFile(resolve(dist, 'media', `tour-${language}.vtt`), captions(language));
}
await writeFile(resolve(dist, '404.html'), html({ language: 'zh', path: '404/' }));
await writeFile(resolve(dist, '.nojekyll'), '');
await writeFile(resolve(dist, 'sitemap.xml'), renderSitemap());
await writeFile(resolve(dist, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}sitemap.xml\n`);
console.log(`Exported ${routes.length} complete HTML pages and text equivalents for ${siteUrl}`);
