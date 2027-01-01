import { renderToString } from 'react-dom/server';
import { createCache, extractStyle, StyleProvider } from '@ant-design/cssinjs';
import { App, type Route } from './App';
import { Guide } from './pages/Guide';
import { renderHead } from './lib/metadata';
export { languages, languageTags, pagePath } from './lib/site';
export { routes } from './lib/routes';
export { renderMarkdown, renderReference } from './lib/markdown';
export { renderSitemap } from './lib/sitemap';
export { captions } from './lib/tour';

export function render(route: Route) {
  const cache = createCache();
  const body = renderToString(
    <StyleProvider cache={cache}>
      <App {...route} Guide={Guide} />
    </StyleProvider>,
  );
  return { body, head: `${renderHead(route)}\n${extractStyle(cache)}` };
}
