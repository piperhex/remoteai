import type { Route } from '../App';
import { copy, homeFaqs } from '@remoteai/i18n/website-content/copy';
import { featureContent, features } from '@remoteai/i18n/website-content/features';
import { tour } from '@remoteai/i18n/website-content/tour';
import type { Language } from '@remoteai/i18n/website-content/types';
import { languageNames, ui } from '@remoteai/i18n/website-content/ui-text';
import { guideChapter, guidePathForFeature } from './guide';
import { guideChapterText, guideIndexText } from './guide-content';
import { absolute, pageFeature, pageImages, pageMetadata, pageUrl } from './page-info';
import { resourceMarkdown } from './resource-content';
import { routes } from './routes';
import { languages, sourceUrl, LINKS } from './site';
import { chapters, movie, timecode } from './tour';

function faqText(items: { question: string; answer: string }[]) {
  return items.map(item => `### ${item.question}\n\n${item.answer}`).join('\n\n');
}

function productFacts(language: Language) {
  const { guide } = copy(language);
  return `## ${guide.factsTitle}\n\n` + guide.facts.map(([key, value]) => `- **${key}** — ${value}`).join('\n');
}

function featureText(route: Route) {
  const feature = pageFeature(route.path);
  if (!feature) return '';
  const t = copy(route.language);
  const content = featureContent(feature, route.language);
  const [photo] = pageImages(route);
  return [
    ...(photo ? [`![${photo.alt}](${photo.url})`] : []),
    `## ${t.common.audience}\n\n${content.audience}`,
    ...content.sections.map(
      section =>
        `## ${section.title}\n\n${section.body}\n\n${section.points.map(point => `- ${point}`).join('\n')}`,
    ),
    `## ${t.common.steps}\n\n${content.steps.map((step, index) => `${index + 1}. ${step}`).join('\n')}`,
    `## ${t.common.note}\n\n${content.note}`,
    `## ${t.common.faq}\n\n${faqText(content.faqs)}`,
    `[${t.nav.guide}](${pageUrl({ language: route.language, path: guidePathForFeature(feature.slug) })})`,
    `[${t.common.source}](${sourceUrl(feature.source)})`,
  ].join('\n\n');
}

function productLinks(language: Language) {
  const t = copy(language);
  const links = [
    [tour(language).nav, 'demo/'], [t.nav.download, 'download/'],
    [t.nav.guide, 'guide/'], [t.nav.features, 'features/'],
  ];
  return links.map(([title, path]) => `[${title}](${pageUrl({ language, path })})`).join(' · ');
}

function tourText(language: Language) {
  const t = tour(language);
  return [
    t.recording,
    `[${t.download} · MP4](${absolute(movie)})`,
    ...chapters(language).map(({ title, first, second, url, start }) =>
      `## [${timecode(start)} · ${title}](${url})\n\n${first} ${second}`,
    ),
    productLinks(language),
  ];
}

function catalogText({ language, path }: Route) {
  const t = copy(language);
  return [
    ...(!path ? [productFacts(language), productLinks(language)] : []),
    ...features.map(feature => {
      const content = featureContent(feature, language);
      const url = pageUrl({ language, path: `features/${feature.slug}/` });
      return `## [${content.title}](${url})\n\n${content.summary}`;
    }),
    ...(!path ? [`## ${t.home.faqTitle}`, faqText(homeFaqs[language])] : []),
  ];
}

function pageSections(route: Route) {
  const { language, path } = route;
  const t = copy(language);
  if (!path || path === 'features/') return catalogText(route);
  if (path === 'demo/') return tourText(language);
  if (path === 'resources/') return [resourceMarkdown(language)];
  if (path === 'download/') return [
    ...t.download.cards.map(card =>
      `## ${card.name}\n\n${card.detail}\n\n${card.packages}\n\n[${t.download.latest}](${LINKS.latest})`,
    ),
    t.download.available,
    `## ${t.download.webTitle}\n\n${t.download.webBody}\n\n[${t.common.web}](${LINKS.web})`,
    `[${t.download.mobileLink}](${LINKS.mobile})\n\n${t.download.mobileNote}`,
    t.download.note,
  ];
  const chapter = guideChapter(path);
  if (chapter) return [...guideChapterText(language, chapter), productLinks(language)];
  if (path === 'guide/') return [
    productLinks(language),
    ...guideIndexText(language),
    productFacts(language),
    `## ${t.common.faq}\n\n${faqText(homeFaqs[language])}`,
    `## ${t.guide.troubleshooting}\n\n${t.guide.troubleshootingBody}`,
    `[${t.footer.issues}](${LINKS.issues})`,
  ];
  return [featureText(route)];
}

export function renderMarkdown(route: Route) {
  const meta = pageMetadata(route);
  const sections = [
    `# ${meta.title}`, `> ${meta.description}`,
    `[${ui(route.language, 'reference')}](${pageUrl(route)})`,
    ...pageSections(route),
    `[GitHub](${LINKS.repository}) · [Apache-2.0](${LINKS.license})`,
  ];
  return `${sections.join('\n\n')}\n`;
}

export function renderReference(language: Language) {
  const t = copy(language);
  const home = pageUrl({ language, path: '' });
  const pages = routes.filter(route => route.language === language);
  const faq = homeFaqs[language];
  const links = pages.map(route => {
    const meta = pageMetadata(route);
    return `- [${meta.title}](${pageUrl(route)}index.md) — ${meta.description}`;
  });
  const index = [
    '# Remote AI',
    `> ${faq[0].answer}`,
    t.home.remoteNote,
    t.download.note,
    `## ${t.footer.text}`,
    links.join('\n'),
    `- [${ui(language, 'fullReference')}](${home}llms-full.txt)`,
    `## ${ui(language, 'reference')}`,
    [`- [GitHub](${LINKS.repository})`, `- [Apache-2.0](${LINKS.license})`,
      `- [${t.footer.releases}](${LINKS.releases})`].join('\n'),
    `## ${ui(language, 'languageSwitch')}`,
    languages.filter(item => item !== language)
      .map(item => `- [${languageNames[item]}](${pageUrl({ language: item, path: '' })}llms.txt)`).join('\n'),
  ].join('\n\n');
  return { index: index + '\n', full: pages.map(renderMarkdown).join('\n---\n\n') };
}
