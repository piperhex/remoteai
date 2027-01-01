import { useRef, useState, type KeyboardEvent } from 'react';
import { ArrowUpRight, BookOpen, ChevronDown, List, Search, X } from 'lucide-react';
import { copy } from '@remoteai/i18n/website-content/copy';
import { clientGuide } from '@remoteai/i18n/website-content/guide';
import type { Language } from '@remoteai/i18n/website-content/types';
import { additionalGuides } from '../lib/guide-topics';
import { guideChapters, type GuideChapter } from '../lib/guide';
import { href } from '../lib/site';

interface NavigationProps {
  language: Language;
  chapter?: GuideChapter;
}

function searchGuide(language: Language, query: string) {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const guide = clientGuide(language);
  const sections = copy(language).guide.sections;
  const matches = (values: string[]) => {
    const text = values.join(' ').toLowerCase();
    return terms.every(term => text.includes(term));
  };
  const more = terms.length ? additionalGuides(language).filter(item =>
    matches([item.title, ...item.keywords])) : [];
  const results = guideChapters.flatMap(chapter => {
    const { id, number, section, images } = chapter;
    const { title, summary, note, steps } = guide.chapters[id];
    const overview = [number, title, sections[section].title];
    const details = steps.map((step, i) => [
      step.title, step.body, ...images[i].map(name => guide.captions[name]),
      id === 'send' && i === 1 ? guide.sample : '',
    ]);
    if (!matches([...overview, summary, note, ...details.flat()])) return [];
    const hit = matches(overview) ? -1 : details.findIndex(step => matches([...overview, ...step]));
    return [{ ...chapter, title, step: steps[hit]?.title, anchor: hit < 0 ? '' : `#step-${hit + 1}` }];
  });
  return { results, more };
}

function ChapterLinks({ language, chapter, query }: NavigationProps & { query: string }) {
  const t = clientGuide(language);
  const { results, more } = searchGuide(language, query);
  if (!results.length && !more.length) return <p className="guide-empty" role="status">{t.empty}</p>;
  return (
    <>
      {copy(language).guide.sections.map(({ title }, index) => {
        const links = results.filter(item => item.section === index);
        if (!links.length) return null;
        return (
          <div className="guide-group" key={title}>
            <strong>{title}</strong>
            {links.map(item => (
              <a key={item.id} href={href(language, item.path + item.anchor)}
                aria-current={item.id === chapter?.id ? 'page' : undefined}>
                <span>{item.number}</span>
                <span>{item.title}{item.step && <small>{item.step}</small>}</span>
              </a>
            ))}
          </div>
        );
      })}
      {more.length > 0 && (
        <div className="guide-group">
          <strong>{t.more}</strong>
          {more.map(item => (
            <a key={item.path} href={href(language, item.path)}>
              <ArrowUpRight size={14} aria-hidden="true" />{item.title}
            </a>
          ))}
        </div>
      )}
    </>
  );
}

function GuideSearch({ language, query, onChange }: {
  language: Language;
  query: string;
  onChange: (value: string) => void;
}) {
  const t = clientGuide(language);
  const input = useRef<HTMLInputElement>(null);
  function clear() {
    onChange('');
    input.current?.focus();
  }
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Escape') clear();
    if (event.key !== 'Enter' || !query.trim()) return;
    const matches = document.querySelectorAll<HTMLAnchorElement>('#guide-results a');
    if (matches.length === 1) matches[0].click();
  }
  return (
    <div className="guide-search" role="search" aria-label={t.search}>
      <Search size={16} aria-hidden="true" />
      <input type="search" value={query} placeholder={t.search} aria-label={t.search} ref={input}
        aria-controls="guide-results" onChange={event => onChange(event.target.value)}
        onKeyDown={onKeyDown} />
      {query && <button type="button" onClick={clear} aria-label={t.clear}><X size={16} /></button>}
    </div>
  );
}

export function GuideNavigation({ language, chapter }: NavigationProps) {
  const t = clientGuide(language);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  return (
    <nav className="guide-navigation" aria-label={t.contents}>
      <button className="guide-toggle" type="button" aria-expanded={open} aria-controls="guide-list"
        onClick={() => setOpen(!open)}>
        <List size={18} aria-hidden="true" />{t.contents}<ChevronDown size={17} aria-hidden="true" />
      </button>
      <div id="guide-list">
        <a className="guide-index" href={href(language, 'guide/')} aria-current={!chapter ? 'page' : undefined}>
          <BookOpen size={17} aria-hidden="true" />{t.overview}
        </a>
        <GuideSearch language={language} query={query} onChange={setQuery} />
        <div id="guide-results" aria-live="polite" onClick={event => {
          if (event.target instanceof Element && event.target.closest('a')) setOpen(false);
        }}>
          <ChapterLinks language={language} chapter={chapter} query={query} />
        </div>
      </div>
    </nav>
  );
}
