import { copy } from '@remoteai/i18n/website-content/copy';
import { clientGuide, type GuideImage } from '@remoteai/i18n/website-content/guide';
import type { Language } from '@remoteai/i18n/website-content/types';
import type { Route } from '../App';
import { additionalGuides } from './guide-topics';
import { chapterDemo, guideChapter, guideChapters, guidePhoto, type GuideChapter } from './guide';
import { absolute, pageImages, pageUrl } from './page-info';
import { asset, languageTags } from './site';

const imageUrl = (image: GuideImage) => absolute(asset(`${guidePhoto(image)}.webp`));

function chapterList(language: Language) {
  const t = clientGuide(language);
  return {
    '@type': 'ItemList',
    '@id': pageUrl({ language, path: 'guide/' }) + '#contents',
    name: t.contents,
    numberOfItems: guideChapters.length,
    itemListElement: guideChapters.map(({ index, id, path }) => ({
      '@type': 'ListItem', position: index + 1, name: t.chapters[id].title, url: pageUrl({ language, path }),
    })),
  };
}

export function guideSchema(route: Route) {
  const { path, language } = route;
  if (path === 'guide/') return chapterList(language);
  const chapter = guideChapter(path);
  if (!chapter) return;
  const t = clientGuide(language);
  const content = t.chapters[chapter.id];
  const url = pageUrl(route);
  const reference = chapter.id === 'troubleshooting';
  const steps = content.steps.map(({ title, body }, index) => ({
    '@type': reference ? 'WebPageElement' : 'HowToStep',
    position: index + 1,
    name: title,
    text: body,
    url: `${url}#step-${index + 1}`,
    image: chapter.images[index].length ? chapter.images[index].map(imageUrl) : undefined,
  }));
  return {
    '@type': reference ? 'TechArticle' : 'HowTo',
    '@id': url + '#instructions',
    url,
    name: content.title,
    description: content.summary,
    inLanguage: languageTags[language],
    isPartOf: { '@id': pageUrl({ language, path: 'guide/' }) + '#webpage' },
    image: pageImages(route).map(image => image.url),
    ...(reference ? { hasPart: steps } : { step: steps }),
  };
}

export function guideIndexText(language: Language) {
  const t = clientGuide(language);
  const groups = copy(language).guide.sections.map(({ title, body }, index) => {
    const links = guideChapters.filter(item => item.section === index).map(({ id, number, path }) =>
      `- [${number} · ${t.chapters[id].title}](${pageUrl({ language, path })})`);
    return [`## ${title}`, body, links.join('\n')].join('\n\n');
  });
  const additional = additionalGuides(language).map(({ title, path }) =>
    `- [${title}](${pageUrl({ language, path })})`);
  groups.push([`## ${t.more}`, t.moreDescription, additional.join('\n')].join('\n\n'));
  return [t.source, `![${t.captions.workspace}](${imageUrl('workspace')})`, ...groups];
}

export function guideChapterText(language: Language, chapter: GuideChapter) {
  const t = clientGuide(language);
  const content = t.chapters[chapter.id];
  const sections = content.steps.map(({ title, body }, index) => [
    `## ${index + 1}. ${title}`,
    body,
    ...(chapter.id === 'send' && index === 1 ? [`**${t.example}**\n\n> ${t.sample}`] : []),
    ...chapter.images[index].map(id => `![${t.captions[id]}](${imageUrl(id)})`),
  ].join('\n\n'));
  const clip = chapterDemo(language, chapter.id);
  if (clip) sections.unshift(`[${clip.title}](${clip.url})`);
  return [...sections, `## ${t.tip}\n\n${content.note}`, t.source];
}
