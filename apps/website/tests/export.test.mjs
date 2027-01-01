import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { siteUrl, basePath, resolveSiteUrl } from '../scripts/site.config.mjs';

const dist = resolve('dist');
const sitemap = readFileSync(resolve(dist, 'sitemap.xml'), 'utf8');
const urls = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1]);
const htmlFiles = urls.map((url) => ({
  url,
  html: readFileSync(resolve(dist, new URL(url).pathname.slice(basePath.length), 'index.html'), 'utf8'),
}));
const languageTags = { zh: 'zh-CN', en: 'en', ru: 'ru', ja: 'ja' };
const prefixes = { zh: '', en: 'en/', ru: 'ru/', ja: 'ja/' };

function pageLanguage(url) {
  const path = new URL(url).pathname.slice(basePath.length);
  if (path.startsWith('en/')) return { language: 'en', path: path.slice(3) };
  if (path.startsWith('ru/')) return { language: 'ru', path: path.slice(3) };
  if (path.startsWith('ja/')) return { language: 'ja', path: path.slice(3) };
  return { language: 'zh', path };
}

test('exports every language, every feature, and crawlable content without JavaScript', () => {
  assert.equal(urls.length, 136);
  assert.equal(new Set(urls).size, urls.length);
  for (const language of Object.keys(languageTags)) {
    assert.equal(urls.filter((url) => pageLanguage(url).language === language).length, 34, language);
  }
  const titles = new Set();
  for (const { url, html } of htmlFiles) {
    assert.equal((html.match(/<h1\b/g) ?? []).length, 1, url);
    assert.ok(!html.includes('<!--site-body-->'), url);
    assert.ok(!html.includes('<!--site-head-->'), url);
    assert.ok(html.includes('id="main"'), url);
    assert.ok(html.includes('<h2'), url);
    const title = html.match(/<title>(.*?)<\/title>/)?.[1];
    assert.ok(title, url);
    assert.ok(!titles.has(title), `Duplicate title: ${title}`);
    titles.add(title);
    assert.ok(html.includes(`rel="canonical" href="${url}"`), url);
    const { language, path } = pageLanguage(url);
    for (const [other, tag] of Object.entries(languageTags)) {
      const alternate = new URL(`${prefixes[other]}${path}`, siteUrl).href;
      assert.ok(html.includes(`rel="alternate" hreflang="${tag}" href="${alternate}"`), `${url} ${tag}`);
    }
    assert.ok(html.includes(`rel="alternate" hreflang="x-default" href="${new URL(path, siteUrl).href}"`), url);
    assert.ok(html.includes(`<html lang="${languageTags[language]}">`), url);
    const locale = { zh: 'zh_CN', en: 'en_US', ru: 'ru_RU', ja: 'ja_JP' }[language];
    assert.ok(html.includes(`<meta property="og:locale" content="${locale}">`), url);
    assert.equal((html.match(/property="og:locale:alternate"/g) ?? []).length, 3, url);
    const graphs = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)];
    assert.equal(graphs.length, 1, url);
    assert.ok(
      JSON.parse(graphs[0][1])['@graph'].some((node) => node['@type'] === 'WebPage'),
      url,
    );
    assert.ok(html.includes('data-css-hash'), `Missing prerendered Ant Design styles: ${url}`);
    assert.ok(!html.includes('css-dev-only-do-not-override'), `Server styles differ from the production client: ${url}`);
  }
});

test('English and Russian pages never fall back to Chinese text', () => {
  for (const { url, html } of htmlFiles.filter(({ url }) => ['en', 'ru'].includes(pageLanguage(url).language))) {
    // Only native language names in the language and subtitle selectors may use Han characters.
    const text = html.replace(/<a [^>]*hreflang="(?:zh-CN|ja)"[^>]*>.*?<\/a>/gi, '')
      .replace(/(<track [^>]*srclang="(?:zh-CN|ja)"[^>]* )label="[^"]+"/gi, '$1');
    assert.equal(text.match(/\p{Script=Han}+/u)?.[0], undefined, url);
    const markdown = readFileSync(resolve(dist, new URL(url).pathname.slice(basePath.length), 'index.md'), 'utf8');
    assert.equal(markdown.match(/\p{Script=Han}+/u)?.[0], undefined, `${url}index.md`);
  }
});

test('preloads the guide module only on pages that use the interactive manual', () => {
  const manifest = JSON.parse(readFileSync(resolve(dist, '.vite/manifest.json'), 'utf8'));
  const chunk = manifest['src/pages/Guide.tsx'];
  assert.ok(chunk.isDynamicEntry);
  const tag = `<link rel="modulepreload" crossorigin href="${basePath}${chunk.file}">`;
  for (const { url, html } of htmlFiles) {
    assert.equal(html.includes(tag), pageLanguage(url).path.startsWith('guide/'), url);
  }
});

test('the language switch links every page to the same page in the other languages', () => {
  for (const { url, html } of htmlFiles) {
    const { language, path } = pageLanguage(url);
    const links = [...html.matchAll(/<a class="language-link" href="([^"]+)"/g)].map((match) => match[1]);
    const expected = Object.keys(prefixes)
      .filter((other) => other !== language)
      .map((other) => `${basePath}${prefixes[other]}${path}`);
    assert.deepEqual(links, expected, url);
  }
});

test('all local links, navigation targets, styles, scripts and images resolve in the export', () => {
  for (const { url, html } of htmlFiles) {
    const targets = [...html.matchAll(/\b(?:href|src|poster)="([^"]+)"/g)].map((match) => match[1]);
    for (const [, candidates] of html.matchAll(/\bsrcset="([^"]+)"/gi)) {
      targets.push(...candidates.split(',').map(item => item.trim().split(' ')[0]));
    }
    for (const target of targets) {
      if (/^(?:data:|mailto:|tel:)/.test(target)) continue;
      const resolved = new URL(target.replace(/&amp;/g, '&'), url);
      if (resolved.origin !== new URL(siteUrl).origin) continue;
      assert.ok(resolved.pathname.startsWith(basePath), `Outside website base: ${target}`);
      let file = resolve(dist, decodeURI(resolved.pathname.slice(basePath.length)));
      if (resolved.pathname.endsWith('/')) file = resolve(file, 'index.html');
      assert.ok(existsSync(file), `${url} links to missing ${target}`);
      if (resolved.hash && file.endsWith('.html')) {
        const document = readFileSync(file, 'utf8');
        assert.ok(document.includes(`id="${resolved.hash.slice(1)}"`), `Missing fragment: ${target} on ${url}`);
      }
    }
  }
});

test('feature exports contain detailed explanations, steps, images and matching text versions', () => {
  for (const { url, html } of htmlFiles.filter(({ url }) => /\/features\/[^/]+\/$/.test(url))) {
    assert.ok((html.match(/id="section-/g) ?? []).length >= 3, url);
    assert.ok(html.includes('id="getting-started"'), url);
    assert.ok(html.includes('<figure'), url);
    assert.ok(html.includes('<figcaption'), url);
    const faq = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1])['@graph'].find(
      (node) => node['@type'] === 'FAQPage',
    );
    assert.equal(faq.mainEntity.length, 2, url);
    const markdown = readFileSync(resolve(dist, new URL(url).pathname.slice(basePath.length), 'index.md'), 'utf8');
    assert.ok(markdown.length > 900, url);
    assert.ok(markdown.includes('https://github.com/piperhex/remoteai/blob/master/'), url);
  }
});

test('the AI resources page lists every resource with a description in every language', () => {
  const groups = ['models', 'docs', 'open-tools', 'agents', 'learn'];
  for (const [language, prefix] of Object.entries(prefixes)) {
    const url = new URL(`${prefix}resources/`, siteUrl).href;
    assert.ok(urls.includes(url), url);
    const folder = resolve(dist, `${prefix}resources`);
    const html = readFileSync(resolve(folder, 'index.html'), 'utf8');
    const cards = [...html.matchAll(/<a class="resource-card"[^>]*>/g)].map((match) => match[0]);
    assert.equal(cards.length, 26, url);
    for (const card of cards) {
      assert.match(card, /href="https:\/\/[^"]+"/, url);
      assert.ok(card.includes('target="_blank"') && card.includes('rel="noopener noreferrer"'), card);
    }
    for (const group of groups) {
      assert.ok(html.includes(`id="${group}"`), `${url} #${group}`);
      assert.ok(html.includes(`href="#${group}"`), `${url} navigation to #${group}`);
    }
    const graph = JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1])['@graph'];
    const list = graph.find((node) => node['@type'] === 'ItemList');
    assert.equal(list?.numberOfItems, 26, url);
    assert.equal(list.itemListElement.length, 26, url);
    for (const { item } of list.itemListElement) {
      assert.ok(item.name && item.url.startsWith('https://') && item.description, `${url} ${item.name}`);
      // Russian descriptions come from resources-ru.ts; an English fallback here means a missing translation.
      if (language === 'ru') assert.match(item.description, /\p{Script=Cyrillic}/u, `${url} ${item.name}`);
      if (language === 'ja') assert.match(item.description, /[\u3040-\u30ff]/u, `${url} ${item.name}`);
    }
    const markdown = readFileSync(resolve(folder, 'index.md'), 'utf8');
    assert.equal((markdown.match(/^- \[[^\]]+\]\(https:\/\/[^)]+\): \S/gm) ?? []).length, 26, `${url}index.md`);
  }
});

test('404 is not indexed and discovery files use the configured deployment URL', () => {
  assert.ok(readFileSync(resolve(dist, '404.html'), 'utf8').includes('noindex, follow'));
  assert.ok(readFileSync(resolve(dist, 'robots.txt'), 'utf8').includes(`Sitemap: ${siteUrl}sitemap.xml`));
  assert.ok(readFileSync(resolve(dist, 'llms.txt'), 'utf8').includes(`${siteUrl}features/codex-gui/index.md`));
  assert.ok(existsSync(resolve(dist, '.nojekyll')));
  assert.ok(!existsSync(resolve(dist, 'entry-server.js')));
});

test('custom domains and subpaths normalize safely', () => {
  assert.equal(resolveSiteUrl('https://example.com'), 'https://example.com/');
  assert.equal(resolveSiteUrl('https://example.com/product'), 'https://example.com/product/');
  assert.throws(() => resolveSiteUrl('javascript:alert(1)'));
  assert.throws(() => resolveSiteUrl('https://example.com/?preview=1'));
  assert.throws(() => resolveSiteUrl('https://user:secret@example.com/'));
});

function graphFor(html) {
  return JSON.parse(html.match(/<script type="application\/ld\+json">(.*?)<\/script>/)[1])['@graph'];
}

function textFor(url) {
  return readFileSync(resolve(dist, new URL(url).pathname.slice(basePath.length), 'index.md'), 'utf8');
}

function asHtml(value) {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll("'", '&#x27;')
    .replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

test('links visible product facts and FAQs to their localized canonical pages', () => {
  for (const { url, html } of htmlFiles) {
    const { path, language } = pageLanguage(url);
    const schema = graphFor(html);
    const find = type => schema.find(node => node['@type'] === type);
    const page = find('WebPage');
    assert.equal(page.url, url);
    assert.equal(page.isPartOf['@id'], find('WebSite')['@id']);
    assert.equal(page.inLanguage, languageTags[language]);
    assert.ok(html.includes('name="twitter:image:alt" content="'), url);
    if (path) {
      const crumbs = find('BreadcrumbList');
      assert.equal(page.breadcrumb['@id'], crumbs['@id']);
      assert.equal(crumbs.itemListElement.at(-1).item, url);
    }
    if (!path || path === 'download/') {
      const product = find('SoftwareApplication');
      assert.equal(product['@id'], page.mainEntity['@id']);
      assert.equal(product.name, 'Remote AI');
      assert.equal(product.featureList.length, 13);
      assert.ok(product.screenshot.includes(`${siteUrl}media/review.webp`));
      assert.ok(!product.aggregateRating);
    }
    if (path === 'features/') {
      const list = find('ItemList');
      assert.equal(list.itemListElement.length, 13);
      for (const item of list.itemListElement) assert.ok(urls.includes(item.url), item.url);
    }
    const faq = find('FAQPage');
    if (!faq) continue;
    assert.equal(faq['@id'], `${url}#faq`);
    const text = textFor(url);
    assert.equal(faq.mainEntity.length, path.startsWith('features/') ? 2 : 6);
    for (const { name, acceptedAnswer } of faq.mainEntity) {
      for (const value of [name, acceptedAnswer.text]) {
        assert.ok(html.split('<body>')[1].includes(asHtml(value)), `${url} ${value}`);
        assert.ok(text.includes(value), `${url}index.md ${value}`);
      }
    }
  }
});

const guideIds = [
  'install', 'accounts', 'providers', 'projects', 'send', 'activity', 'review', 'connect',
  'mobile', 'checks', 'feedback', 'history', 'usage', 'tools', 'troubleshooting',
];

function checkGuideStep(step, { url, body, markdown }) {
  assert.equal(step.url, url + '#step-' + step.position);
  assert.ok(body.includes('id="step-' + step.position + '"'));
  for (const value of [step.name, step.text]) {
    assert.ok(body.includes(asHtml(value)), url);
    assert.ok(markdown.includes(value), url);
  }
  for (const image of step.image ?? []) {
    assert.ok(body.includes('href="' + new URL(image).pathname + '"'), image);
    assert.ok(markdown.includes('](' + image + ')'), image);
  }
}

function checkGuideChapter({ url, name, position }, { root, language }) {
  const id = guideIds[position - 1];
  assert.equal(url, root + id + '/');
  const { html } = htmlFiles.find(item => item.url === url);
  const body = html.split('<body>')[1];
  const markdown = textFor(url);
  assert.doesNotMatch(body, /<iframe\b|\.pdf\b/i);
  assert.ok(body.includes('<h1>' + asHtml(name) + '</h1>'), url);
  assert.ok(markdown.includes(name), url);
  const schema = graphFor(html);
  const find = type => schema.find(node => node['@type'] === type);
  const page = find('WebPage');
  const article = find(id === 'troubleshooting' ? 'TechArticle' : 'HowTo');
  assert.equal(page.mainEntity['@id'], article['@id']);
  assert.equal(find('BreadcrumbList').itemListElement[1].item, root);
  assert.equal(article.name, name);
  assert.equal(article.inLanguage, languageTags[language]);
  assert.equal(find('FAQPage'), undefined);
  assert.equal(page.citation, undefined);
  const steps = article.step ?? article.hasPart;
  const stepCount = { troubleshooting: 4, usage: 3 };
  assert.equal(steps.length, stepCount[id] ?? 2);
  assert.deepEqual(steps.flatMap(step => step.image ?? []), page.image);
  assert.equal((body.match(/<figcaption>/g) ?? []).length, page.image.length);
  for (const step of steps) checkGuideStep(step, { url, body, markdown });
  return page.image;
}

test('every guide has 15 linked chapters, 39 captioned captures and matching HTML and text steps', () => {
  for (const [language, prefix] of Object.entries(prefixes)) {
    const root = siteUrl + prefix + 'guide/';
    const overview = htmlFiles.find(item => item.url === root);
    const directory = graphFor(overview.html).find(node => node['@type'] === 'ItemList');
    const workspace = siteUrl + 'media/guide-workspace.webp';
    const pictures = new Set([workspace]);
    assert.equal(directory.itemListElement.length, guideIds.length);
    assert.equal(new Set(directory.itemListElement.map(item => item.url)).size, guideIds.length);
    assert.ok(textFor(root).includes(workspace));
    assert.ok(overview.html.includes('media/guide-workspace.webp'));
    assert.doesNotMatch(overview.html, /<iframe\b|\.pdf\b/i);
    for (const item of directory.itemListElement) {
      const { url } = item;
      assert.ok(overview.html.includes('href="' + new URL(url).pathname + '"'), url);
      assert.ok(textFor(root).includes('](' + url + ')'), url);
      const images = checkGuideChapter(item, { root, language });
      for (const image of images) pictures.add(image);
    }
    assert.equal(pictures.size, 39, language);
  }
});

test('sitemap lists localized URLs, on-page images and one watch page per language', () => {
  assert.ok(sitemap.includes('xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"'));
  assert.equal((sitemap.match(/<video:video>/g) ?? []).length, 4);
  for (const { url, html } of htmlFiles) {
    const { path } = pageLanguage(url);
    const entry = sitemap.split(`<loc>${url}</loc>`)[1].split('</url>')[0];
    assert.equal((entry.match(/<xhtml:link /g) ?? []).length, 5);
    const alternates = [...html.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)];
    for (const [, tag, alternate] of alternates) {
      assert.ok(entry.includes(`hreflang="${tag}" href="${alternate}"`), url);
    }
    const images = [...entry.matchAll(/<image:loc>(.*?)<\/image:loc>/g)].map(match => match[1]);
    if (!path) assert.ok(images.length >= 5);
    if (path === 'features/') assert.equal(images.length, 12);
    for (const image of images) {
      assert.ok(image.startsWith(`${siteUrl}media/`), image);
      assert.ok(html.includes(`="${new URL(image).pathname}"`), `${url} ${image}`);
    }
    if (path !== 'demo/') continue;
    assert.ok(entry.includes(`<video:content_loc>${siteUrl}media/remote-ai-tour.mp4</video:content_loc>`));
    assert.ok(entry.includes(`<video:thumbnail_loc>${siteUrl}media/tour-poster.webp</video:thumbnail_loc>`));
    assert.ok(entry.includes('<video:duration>40</video:duration>'));
  }
});

test('the watch page, transcripts, seek links and WebVTT captions describe the same recording', () => {
  for (const { url, html } of htmlFiles.filter(item => pageLanguage(item.url).path === 'demo/')) {
    const graph = graphFor(html);
    const video = graph.find(node => node['@type'] === 'VideoObject');
    assert.equal(graph.find(node => node['@type'] === 'WebPage').mainEntity['@id'], video['@id']);
    assert.equal(video.url, url);
    assert.equal(video.contentUrl, `${siteUrl}media/remote-ai-tour.mp4`);
    assert.equal(video.thumbnailUrl, `${siteUrl}media/tour-poster.webp`);
    assert.equal(video.duration, 'PT40S');
    assert.ok(Number.isFinite(Date.parse(video.uploadDate)));
    assert.ok(html.includes('property="og:type" content="video.other"'));
    assert.ok(html.includes(`property="og:video" content="${video.contentUrl}"`));
    assert.match(html, /<video [^>]*controls=""[^>]*preload="none"/);
    assert.equal((html.match(/<track /g) ?? []).length, 4);
    assert.equal(video.caption.length, 4);
    const { language } = pageLanguage(url);
    const captions = readFileSync(resolve(dist, `media/tour-${language}.vtt`), 'utf8');
    assert.ok(captions.startsWith('WEBVTT\n\n'));
    assert.equal((captions.match(/ --> /g) ?? []).length, 8);
    const markdown = textFor(url);
    const cues = captions.trim().split('\n\n').slice(1).map(cue => cue.split('\n')[1]);
    for (const text of cues) {
      assert.ok(html.includes(asHtml(text)) && markdown.includes(text) && video.transcript.includes(text), text);
    }
    assert.deepEqual(video.hasPart.map(clip => clip.startOffset), [0, 8, 17, 28]);
    for (const clip of video.hasPart) {
      assert.equal(clip.url, `${url}?t=${clip.startOffset}`);
      assert.ok(clip.endOffset > clip.startOffset && clip.endOffset <= 40);
      assert.ok(html.includes(`href="${new URL(url).pathname}?t=${clip.startOffset}"`));
      assert.ok(markdown.includes(clip.url) && markdown.includes(clip.name));
    }
  }
});

test('each language publishes a usable text index and complete pages with traceable sources', () => {
  for (const [language, prefix] of Object.entries(prefixes)) {
    const index = readFileSync(resolve(dist, prefix, 'llms.txt'), 'utf8');
    const full = readFileSync(resolve(dist, prefix, 'llms-full.txt'), 'utf8');
    assert.ok(index.includes(`${siteUrl}${prefix}llms-full.txt`));
    assert.match(index, /Codex.+Claude.+Gemini/);
    assert.ok(index.includes('Apache-2.0'));
    for (const url of urls.filter(item => pageLanguage(item).language === language)) {
      assert.ok(index.includes(`(${url}index.md)`), url);
      const content = textFor(url);
      assert.ok(content.includes(`](${url})`), url);
      assert.ok(full.includes(content), url);
    }
  }
});
