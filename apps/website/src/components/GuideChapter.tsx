import { useState } from 'react';
import { ArrowLeft, ArrowRight, ArrowUpRight, Check, ChevronRight, Copy, Lightbulb, Play } from 'lucide-react';
import { copy } from '@remoteai/i18n/website-content/copy';
import { clientGuide, type GuideChapterId } from '@remoteai/i18n/website-content/guide';
import type { Language } from '@remoteai/i18n/website-content/types';
import { chapterDemo, guideChapters, type GuideChapter } from '../lib/guide';
import { href, LINKS } from '../lib/site';
import { GuideFigures } from './GuideFigures';
import { useGuideReady } from './useGuideReady';

type ChapterProps = { language: Language; chapter: GuideChapter };

function SampleTask({ language }: { language: Language }) {
  const t = clientGuide(language);
  const ready = useGuideReady();
  const [status, setStatus] = useState<'copy' | 'copied' | 'manualCopy'>('copy');
  async function copyTask() {
    try {
      await navigator.clipboard.writeText(t.sample);
      setStatus('copied');
    } catch {
      setStatus('manualCopy');
    }
  }
  return (
    <aside className="guide-example">
      <div>
        <strong>{t.example}</strong>
        <button onClick={copyTask} type="button" disabled={!ready} aria-live="polite">
          {status === 'copied' ? <Check size={15} aria-hidden="true" /> : <Copy size={15} aria-hidden="true" />}
          {t[status]}
        </button>
      </div>
      <p>{t.sample}</p>
    </aside>
  );
}

function ChapterPagination({ language, chapter }: ChapterProps) {
  const t = clientGuide(language);
  const previous = guideChapters[chapter.index - 1];
  const next = guideChapters[chapter.index + 1];
  return (
    <nav className="guide-pagination" aria-label={copy(language).nav.guide}>
      <a href={href(language, previous?.path ?? 'guide/')} rel="prev">
        <span><ArrowLeft size={15} aria-hidden="true" />{t.previous}</span>
        <strong>{previous ? t.chapters[previous.id].title : t.overview}</strong>
      </a>
      <a href={href(language, next?.path ?? 'guide/')} rel={next ? 'next' : undefined}>
        <span>{next ? t.next : t.overview}<ArrowRight size={15} aria-hidden="true" /></span>
        <strong>{next ? t.chapters[next.id].title : copy(language).guide.title}</strong>
      </a>
    </nav>
  );
}

function ChapterAction({ language, chapter }: ChapterProps) {
  const t = copy(language);
  const actions: Partial<Record<GuideChapterId, [string, string]>> = {
    install: [t.common.download, href(language, 'download/')],
    connect: [t.common.web, LINKS.web],
    mobile: [t.common.web, LINKS.web],
    troubleshooting: [t.footer.issues, LINKS.issues],
  };
  const action = actions[chapter.id];
  const demo = chapterDemo(language, chapter.id);
  if (!action && !demo) return null;
  return (
    <div className="guide-quick-links">
      {action && (
        <a className="text-link" href={action[1]}>
          {action[0]}<ArrowUpRight size={16} aria-hidden="true" />
        </a>
      )}
      {demo && (
        <a className="text-link" href={href(language, `demo/?t=${demo.start}`)}>
          <Play size={14} fill="currentColor" aria-hidden="true" />{demo.title}
        </a>
      )}
    </div>
  );
}

export function GuideArticle({ language, chapter }: ChapterProps) {
  const t = clientGuide(language);
  const { guide, nav } = copy(language);
  const content = t.chapters[chapter.id];
  return (
    <article className="guide-article" id="instructions">
      <header className="guide-heading">
        <div className="guide-trail">
          <a href={href(language, 'guide/')}>{nav.guide}</a><ChevronRight size={14} aria-hidden="true" />
          <span>{guide.sections[chapter.section].title}</span>
          <span className="guide-progress">{chapter.number} / {guideChapters.length}</span>
        </div>
        <h1>{content.title}</h1>
        <p>{content.summary}</p>
        <ChapterAction language={language} chapter={chapter} />
      </header>
      {content.steps.map((step, index) => (
        <section className="guide-step" id={`step-${index + 1}`} key={step.title}>
          <h2>
            <a href={`#step-${index + 1}`}><span>{index + 1}</span>{step.title}</a>
          </h2>
          <p>{step.body}</p>
          {chapter.id === 'send' && index === 1 && <SampleTask language={language} />}
          <GuideFigures language={language} images={chapter.images[index]} priority={index === 0} />
        </section>
      ))}
      <aside className="guide-tip">
        <strong><Lightbulb size={17} aria-hidden="true" />{t.tip}</strong>
        <p>{content.note}</p>
      </aside>
      <p className="guide-source">{t.source}</p>
      <ChapterPagination language={language} chapter={chapter} />
    </article>
  );
}
