import { ArrowRight, ArrowUpRight, Play } from 'lucide-react';
import { copy, homeFaqs } from '@remoteai/i18n/website-content/copy';
import { clientGuide } from '@remoteai/i18n/website-content/guide';
import { tour } from '@remoteai/i18n/website-content/tour';
import type { Language } from '@remoteai/i18n/website-content/types';
import { GuideArticle } from '../components/GuideChapter';
import { GuideFigures } from '../components/GuideFigures';
import { GuideNavigation } from '../components/GuideNavigation';
import { Faq } from '../components/Shared';
import { additionalGuides } from '../lib/guide-topics';
import { guideChapters, type GuideChapter } from '../lib/guide';
import { href, LINKS } from '../lib/site';
import { timecode, tourDuration } from '../lib/tour';

type GuideProps = { language: Language; chapter?: GuideChapter };

export function Guide({ language, chapter }: GuideProps) {
  return (
    <div className="shell guide-page">
      <GuideNavigation language={language} chapter={chapter} />
      {chapter
        ? <GuideArticle language={language} chapter={chapter} />
        : <GuideOverview language={language} />}
    </div>
  );
}

function GuideTopics({ language }: GuideProps) {
  const t = clientGuide(language);
  return (
    <section className="guide-topics" id="contents">
      <h2>{t.contents}</h2>
      {copy(language).guide.sections.map((section, index) => (
        <div className="guide-topic" key={section.title}>
          <div>
            <h3>{section.title}</h3>
            <p>{section.body}</p>
          </div>
          <div>
            {guideChapters.filter(item => item.section === index).map(({ id, number, path }) => (
              <a key={id} href={href(language, path)}>
                <span>{number}</span>{t.chapters[id].title}<ArrowRight size={15} aria-hidden="true" />
              </a>
            ))}
          </div>
        </div>
      ))}
      <div className="guide-topic">
        <div>
          <h3>{t.more}</h3>
          <p>{t.moreDescription}</p>
        </div>
        <div>
          {additionalGuides(language).map(({ title, path }) => (
            <a key={path} href={href(language, path)}>
              {title}<ArrowUpRight size={15} aria-hidden="true" />
            </a>
          ))}
        </div>
      </div>
    </section>
  );
}

function GuideOverview({ language }: GuideProps) {
  const t = copy(language);
  const guide = clientGuide(language);
  return (
    <article className="guide-overview">
      <header className="guide-heading">
        <p className="eyebrow">{t.guide.label}</p>
        <h1>{t.guide.title}</h1>
        <p>{t.guide.description}</p>
        <div className="guide-actions">
          <a href={href(language, guideChapters[0].path)}>
            {guide.begin}<ArrowRight size={16} aria-hidden="true" />
          </a>
          <a className="guide-demo" href={href(language, 'demo/?t=0')}>
            <Play size={14} fill="currentColor" aria-hidden="true" />{tour(language).watch} · {timecode(tourDuration)}
          </a>
        </div>
      </header>
      <GuideFigures language={language} images={['workspace']} priority />
      <p className="guide-source">{guide.source}</p>
      <GuideTopics language={language} />
      <GuideHelp language={language} />
    </article>
  );
}

function GuideHelp({ language }: GuideProps) {
  const t = copy(language);
  return (
    <>
      <section className="product-facts">
        <h2>{t.guide.factsTitle}</h2>
        <dl>
          {t.guide.facts.map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
        <a className="text-link" href={LINKS.repository}>
          GitHub
          <ArrowUpRight size={16} />
        </a>
      </section>
      <Faq title={t.common.faq} items={homeFaqs[language]} />
      <section className="troubleshooting">
        <h2>{t.guide.troubleshooting}</h2>
        <p>{t.guide.troubleshootingBody}</p>
        <a className="text-link" href={LINKS.issues}>
          {t.footer.issues}
          <ArrowUpRight size={16} />
        </a>
      </section>
    </>
  );
}
