import type { Route } from '../App';
import { copy, homeFaqs } from '@remoteai/i18n/website-content/copy';
import { featureContent, features } from '@remoteai/i18n/website-content/features';
import { tour } from '@remoteai/i18n/website-content/tour';
import type { Language } from '@remoteai/i18n/website-content/types';
import { guideSchema } from './guide-content';
import { absolute, pageFeature, pageImages, pageMetadata, pageUrl } from './page-info';
import { resourceListSchema } from './resource-content';
import { asset, languages, languageTags, SITE_URL, LINKS, sourceUrl } from './site';
import { chapters, movie, poster, tourDate, tourDuration } from './tour';

const siteId = `${SITE_URL}#website`;
const softwareId = `${SITE_URL}#application`;
const locales = languages.map(language => languageTags[language]);

function applicationSchema(language: Language) {
  return {
    '@type': 'SoftwareApplication',
    '@id': softwareId,
    name: 'Remote AI',
    alternateName: 'Codex Switch',
    url: SITE_URL,
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'Windows, macOS, Linux',
    license: LINKS.license,
    description: homeFaqs[language][0].answer,
    downloadUrl: LINKS.releases,
    screenshot: pageImages({ language, path: '' })
      .filter(image => image.url !== absolute(poster)).map(item => item.url),
    featureList: features.map(item => featureContent(item, language).title),
    sameAs: [LINKS.repository],
    isAccessibleForFree: true,
    offers: { '@type': 'Offer', price: 0, priceCurrency: 'USD', url: pageUrl({ language, path: 'download/' }) },
  };
}

function videoSchema(language: Language) {
  const t = tour(language);
  const url = pageUrl({ language, path: 'demo/' });
  const clips = chapters(language);
  return {
    '@type': 'VideoObject',
    '@id': `${url}#video`,
    name: t.title,
    description: t.description,
    thumbnailUrl: absolute(poster),
    uploadDate: tourDate,
    duration: `PT${tourDuration}S`,
    url,
    contentUrl: absolute(movie),
    encodingFormat: 'video/mp4',
    inLanguage: languageTags[language],
    caption: languages.map(locale => ({
      '@type': 'MediaObject', inLanguage: languageTags[locale], encodingFormat: 'text/vtt',
      contentUrl: absolute(asset(`tour-${locale}.vtt`)),
    })),
    transcript: clips.map(clip => `${clip.first} ${clip.second}`).join('\n'),
    about: { '@id': softwareId },
    isAccessibleForFree: true,
    hasPart: clips.map(({ title, url, start, end }) => ({
      '@type': 'Clip', name: title, url, startOffset: start, endOffset: end,
    })),
  };
}

function breadcrumbSchema(route: Route) {
  const { language, path } = route;
  const t = copy(language);
  const links = [{ name: t.common.home, path: '' }];
  if (path.startsWith('features/') && path !== 'features/') links.push({ name: t.nav.features, path: 'features/' });
  if (path.startsWith('guide/') && path !== 'guide/') links.push({ name: t.nav.guide, path: 'guide/' });
  links.push({ name: pageMetadata(route).title.split(/ — | \| /)[0], path });
  return {
    '@type': 'BreadcrumbList',
    '@id': `${pageUrl(route)}#breadcrumbs`,
    itemListElement: links.map((link, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: link.name,
      item: pageUrl({ language, path: link.path }),
    })),
  };
}

function faqSchema(route: Route) {
  const { language, path } = route;
  const feature = pageFeature(path);
  const items = feature ? featureContent(feature, language).faqs : homeFaqs[language];
  if (!feature && path && path !== 'guide/') return null;
  return {
    '@type': 'FAQPage',
    '@id': `${pageUrl(route)}#faq`,
    isPartOf: { '@id': `${pageUrl(route)}#webpage` },
    inLanguage: languageTags[language],
    mainEntity: items.map(item => ({
      '@type': 'Question',
      name: item.question,
      acceptedAnswer: { '@type': 'Answer', text: item.answer },
    })),
  };
}

function featureList(route: Route) {
  return {
    '@type': 'ItemList',
    '@id': `${pageUrl(route)}#features`,
    name: copy(route.language).features.title,
    numberOfItems: features.length,
    itemListElement: features.map((feature, index) => ({
      '@type': 'ListItem',
      position: index + 1,
      name: featureContent(feature, route.language).title,
      url: pageUrl({ language: route.language, path: `features/${feature.slug}/` }),
    })),
  };
}

export function structuredData(route: Route) {
  const { language, path } = route;
  const url = pageUrl(route);
  const meta = pageMetadata(route);
  const main: Record<string, string> = {
    '': softwareId, 'download/': softwareId, 'demo/': `${url}#video`,
    'resources/': `${url}#resources`, 'features/': `${url}#features`,
  };
  const feature = pageFeature(path);
  const guide = guideSchema(route);
  if (guide) main[path] = guide['@id'];
  const page = {
    '@type': 'WebPage',
    '@id': `${url}#webpage`,
    url,
    name: meta.title,
    description: meta.description,
    inLanguage: languageTags[language],
    isPartOf: { '@id': siteId },
    about: { '@id': softwareId },
    mainEntity: main[path] ? { '@id': main[path] } : undefined,
    breadcrumb: path ? { '@id': `${url}#breadcrumbs` } : undefined,
    citation: feature ? sourceUrl(feature.source) : undefined,
    image: pageImages(route).map(image => image.url),
    video: !path || path === 'demo/' ? { '@id': `${pageUrl({ language, path: 'demo/' })}#video` } : undefined,
  };
  const nodes: Record<string, unknown>[] = [
    { '@type': 'WebSite', '@id': siteId, url: SITE_URL, name: 'Remote AI', inLanguage: locales },
    page,
  ];
  if (path) nodes.push(breadcrumbSchema(route));
  if (guide) nodes.push(guide);
  if (path === 'resources/') nodes.push(resourceListSchema(language));
  if (path === 'features/') nodes.push(featureList(route));
  if (!path || path === 'download/') nodes.push(applicationSchema(language));
  if (!path || path === 'demo/') nodes.push(videoSchema(language));
  const faq = faqSchema(route);
  if (faq) nodes.push(faq);
  return { '@context': 'https://schema.org', '@graph': nodes };
}
