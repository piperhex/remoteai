import type { Route } from '../App';
import { tour } from '@remoteai/i18n/website-content/tour';
import { absolute, alternatePages, pageImages, pageUrl } from './page-info';
import { routes } from './routes';
import { movie, poster, tourDate, tourDuration } from './tour';

function xml(text: string) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function videoEntry({ language }: Route) {
  const t = tour(language);
  return [
    '<video:video>',
    `<video:thumbnail_loc>${xml(absolute(poster))}</video:thumbnail_loc>`,
    `<video:title>${xml(t.title)}</video:title>`,
    `<video:description>${xml(t.description)}</video:description>`,
    `<video:content_loc>${xml(absolute(movie))}</video:content_loc>`,
    `<video:duration>${tourDuration}</video:duration>`,
    `<video:publication_date>${tourDate}</video:publication_date>`,
    '</video:video>',
  ].join('');
}

function sitemapEntry(route: Route) {
  return [
    '<url>',
    `<loc>${xml(pageUrl(route))}</loc>`,
    ...alternatePages(route.path).map(({ tag, url }) =>
      `<xhtml:link rel="alternate" hreflang="${tag}" href="${xml(url)}"/>`,
    ),
    ...pageImages(route).map(({ url }) => `<image:image><image:loc>${xml(url)}</image:loc></image:image>`),
    ...(route.path === 'demo/' ? [videoEntry(route)] : []),
    '</url>',
  ].join('\n');
}

export function renderSitemap() {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"',
    '  xmlns:xhtml="http://www.w3.org/1999/xhtml"',
    '  xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"',
    '  xmlns:video="http://www.google.com/schemas/sitemap-video/1.1">',
    ...routes.map(sitemapEntry),
    '</urlset>',
    '',
  ].join('\n');
}
