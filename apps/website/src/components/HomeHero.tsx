import { Button } from 'antd';
import { ArrowUpRight, Codesandbox, Download, Globe2, Laptop, Play, SquareTerminal } from 'lucide-react';
import { copy } from '@remoteai/i18n/website-content/copy';
import { tour } from '@remoteai/i18n/website-content/tour';
import type { Language } from '@remoteai/i18n/website-content/types';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { href, LINKS } from '../lib/site';
import { timecode, tourDuration } from '../lib/tour';
import { Screenshot } from './ProductFigure';

function HeroVisual({ language }: { language: Language }) {
  return (
    <div className="hero-visual">
      <svg className="signal-lines" viewBox="0 0 1000 700" aria-hidden="true" fill="none" stroke="currentColor">
        {Array.from({ length: 32 }, (_, index) => (
          <path key={index} d={`M-50 ${480 + index * 6} C250 ${760 - index * 7}
            760 ${540 + index * 10} 1050 ${-140 + index * 17}`} />
        ))}
      </svg>
      <div className="hero-desktop">
        <Screenshot name="review" language={language} alt={ui(language, 'reviewAlt')} priority
          sizes="(max-width: 940px) 84vw, (min-width: 1300px) 700px, 53vw" />
      </div>
      <div className="hero-phone">
        <Screenshot name="phone" language={language} alt={ui(language, 'phoneAlt')} priority sizes="174px" />
      </div>
    </div>
  );
}

function ProductFacts({ language }: { language: Language }) {
  const t = copy(language);
  const facts = [
    { icon: Laptop, label: ui(language, 'heroDesktop'), value: t.home.platforms, url: href(language, 'download/') },
    { icon: SquareTerminal, label: ui(language, 'assistants'), value: 'Codex · Claude · Gemini',
      url: href(language, 'features/codex-gui/') },
    { icon: Globe2, label: ui(language, 'connections'), value: ui(language, 'remoteClients'),
      url: href(language, 'features/remote-workspace/') },
    { icon: Codesandbox, label: ui(language, 'heroOpenSource'), value: 'Apache-2.0', url: LINKS.license },
  ];
  return (
    <div className="facts-band">
      <dl className="hero-facts shell" aria-label={ui(language, 'heroFacts')}>
        {facts.map(({ icon: Icon, label, value, url }) => (
          <div key={label}>
            <dt><Icon size={22} strokeWidth={1.7} aria-hidden="true" />{label}</dt>
            <dd><a href={url}>{value}</a></dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function HomeHero({ language }: { language: Language }) {
  const t = copy(language);
  return (
    <>
      <div className="home-intro">
        <section className="hero shell">
          <div className="hero-copy">
            <a className="hero-badge" href={href(language, 'features/codex-gui/')}>
              <span aria-hidden="true" />
              {t.home.badge}
              <ArrowUpRight size={14} aria-hidden="true" />
            </a>
            <h1>{t.home.title[0]}<br /><span>{t.home.title[1]}</span></h1>
            <p className="hero-description">{t.home.description}</p>
            <div className="cta-actions">
              <Button type="primary" size="large" href={href(language, 'download/')}>
                <Download size={18} aria-hidden="true" />{t.common.download}
              </Button>
              <Button size="large" href={href(language, 'demo/?t=0')}>
                <Play size={15} fill="currentColor" aria-hidden="true" />
                {tour(language).watch}
                <span className="duration">{timecode(tourDuration)}</span>
              </Button>
            </div>
          </div>
          <HeroVisual language={language} />
        </section>
      </div>
      <ProductFacts language={language} />
    </>
  );
}
