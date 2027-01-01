import type { Route } from '../App';
import { copy, homeFaqs } from '@remoteai/i18n/website-content/copy';
import { featureContent, featureImageAlt, features, findFeature } from '@remoteai/i18n/website-content/features';
import { clientGuide } from '@remoteai/i18n/website-content/guide';
import { guideChapter, guidePhoto } from './guide';
import { resourcesCopy } from '@remoteai/i18n/website-content/resources-copy';
import { tour } from '@remoteai/i18n/website-content/tour';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { asset, languageTags, languages, pagePath, SITE_URL } from './site';
import { poster } from './tour';

export function absolute(path: string) {
  return new URL(path, SITE_URL).href;
}

export function pageUrl({ language, path }: Route) {
  return absolute(pagePath(language, path));
}

export function alternatePages(path: string) {
  const pages = languages.map(language => ({ tag: languageTags[language], url: pageUrl({ language, path }) }));
  return [...pages, { tag: 'x-default', url: absolute(path) }];
}

export function pageFeature(path: string) {
  return path.startsWith('features/') ? findFeature(path.split('/')[1]) : undefined;
}

export function pageMetadata({ language, path }: Route) {
  const t = copy(language);
  const chapter = guideChapter(path);
  if (chapter) {
    const { title, summary } = clientGuide(language).chapters[chapter.id];
    return { title: `${title} — ${t.guide.title}`, description: summary };
  }
  const feature = pageFeature(path);
  if (feature) {
    const content = featureContent(feature, language);
    return {
      title: `${content.title} — ${ui(language, 'featureGuide')} | Remote AI`,
      description: content.summary,
    };
  }
  const pages = {
    '': { title: ui(language, 'homeTitle'), description: homeFaqs[language][0].answer },
    'demo/': { title: `${tour(language).title} | Remote AI`, description: tour(language).description },
    'features/': { title: `${t.nav.features} — Remote AI`, description: t.features.description },
    'download/': {
      title: `${t.nav.download} Remote AI — Windows / macOS / Linux`,
      description: t.download.description,
    },
    'guide/': { title: t.guide.title, description: t.guide.description },
    'resources/': {
      title: `${resourcesCopy(language).title} — Remote AI`, description: resourcesCopy(language).metadata,
    },
    '404/': { title: '404 — Remote AI', description: ui(language, 'notFoundDescription') },
  };
  return pages[path as keyof typeof pages] ?? pages['404/'];
}

export function pageImages({ language, path }: Route) {
  const photo = (name: string, alt: string) => ({ url: absolute(asset(`${name}.webp`)), alt });
  if (path.startsWith('guide/')) {
    const { captions } = clientGuide(language);
    const images = guideChapter(path)?.images.flat() ?? ['workspace'] as const;
    return images.map(id => photo(guidePhoto(id), captions[id]));
  }
  const posterImage = { url: absolute(poster), alt: tour(language).title };
  const pictures = features.filter(item => item.imageKind !== 'diagram');
  const screenshots = pictures.filter(item => {
    if (path === 'features/') return true;
    if (path === 'download/') return item.slug === 'task-review';
    if (!path) return ['codex-gui', 'remote-workspace', 'conversations', 'providers', 'skills'].includes(item.slug);
    return path === `features/${item.slug}/`;
  }).map(item => photo(item.image, featureImageAlt(item, language)));
  if (path === 'demo/') return [posterImage];
  if (path) return screenshots;
  return [
    photo('review', ui(language, 'reviewAlt')), photo('phone', ui(language, 'phoneAlt')), posterImage, ...screenshots,
  ];
}
