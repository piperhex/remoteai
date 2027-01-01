import type { Route } from '../App';
import { tour } from '@remoteai/i18n/website-content/tour';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { absolute, alternatePages, pageMetadata, pageUrl } from './page-info';
import { languages, href, BASE_PATH } from './site';
import { structuredData } from './structured-data';
import { movie, poster } from './tour';

const openGraphLocales: Record<Route['language'], string> = {
  zh: 'zh_CN', en: 'en_US', ru: 'ru_RU', ja: 'ja_JP',
};

export function escapeHtml(value: string) {
  return value.replace(
    /[&<>"']/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character] ?? character,
  );
}

function socialTags(route: Route) {
  const { language, path } = route;
  const { title, description } = pageMetadata(route);
  const video = path === 'demo/';
  const image = absolute(video ? poster : 'media/social-preview.png');
  const alt = video ? tour(language).title : ui(language, 'socialImageAlt');
  const properties = [
    ['og:type', video ? 'video.other' : 'website'],
    ['og:site_name', 'Remote AI'],
    ['og:title', title],
    ['og:description', description],
    ['og:url', pageUrl(route)],
    ['og:image', image],
    ['og:image:type', video ? 'image/webp' : 'image/png'],
    ['og:image:width', video ? '1440' : '1200'],
    ['og:image:height', video ? '810' : '630'],
    ['og:image:alt', alt],
    ['og:locale', openGraphLocales[language]],
    ...languages
      .filter(other => other !== language)
      .map(other => ['og:locale:alternate', openGraphLocales[other]]),
  ];
  if (video) properties.push(
    ['og:video', absolute(movie)], ['og:video:type', 'video/mp4'],
    ['og:video:width', '1920'], ['og:video:height', '1080'],
  );
  return [
    ...properties.map(([key, value]) => `<meta property="${key}" content="${escapeHtml(value)}">`),
    '<meta name="twitter:card" content="summary_large_image">',
    `<meta name="twitter:title" content="${escapeHtml(title)}">`,
    `<meta name="twitter:description" content="${escapeHtml(description)}">`,
    `<meta name="twitter:image" content="${escapeHtml(image)}">`,
    `<meta name="twitter:image:alt" content="${escapeHtml(alt)}">`,
  ];
}

export function renderHead(route: Route) {
  const { language, path } = route;
  const { title, description } = pageMetadata(route);
  const url = pageUrl(route);
  const robots = path === '404/' ? 'noindex, follow' : 'index, follow, max-image-preview:large, max-video-preview:-1';
  const tags = [
    `<title>${escapeHtml(title)}</title>`,
    `<meta name="description" content="${escapeHtml(description)}">`,
    `<meta name="robots" content="${robots}">`,
    `<link rel="icon" type="image/png" href="${BASE_PATH}media/favicon.png">`,
    `<link rel="icon" type="image/svg+xml" href="${BASE_PATH}favicon.svg">`,
    `<link rel="apple-touch-icon" href="${BASE_PATH}apple-touch-icon.png">`,
  ];
  if (path === '404/') return tags.join('\n');
  const schema = JSON.stringify(structuredData(route)).replace(/</g, '\\u003c');
  tags.push(
    ...socialTags(route),
    `<link rel="canonical" href="${escapeHtml(url)}">`,
    `<link rel="alternate" type="text/markdown" href="${escapeHtml(url)}index.md">`,
    `<link rel="help" type="text/plain" href="${escapeHtml(href(language, 'llms.txt'))}">`,
    ...alternatePages(path).map(({ tag, url }) =>
      `<link rel="alternate" hreflang="${tag}" href="${escapeHtml(url)}">`,
    ),
    `<script type="application/ld+json">${schema}</script>`,
  );
  return tags.join('\n');
}
