import { ArrowRight, ArrowUpRight, Github } from 'lucide-react';
import { Button } from 'antd';
import { copy, homeFaqs } from '@remoteai/i18n/website-content/copy';
import { features, featureImageAlt } from '@remoteai/i18n/website-content/features';
import type { Language } from '@remoteai/i18n/website-content/types';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { href, LINKS } from '../lib/site';
import { ClosingCta, Faq } from '../components/Shared';
import { Screenshot } from '../components/ProductFigure';
import { FeatureCard } from '../components/FeatureCard';
import { HomeHero } from '../components/HomeHero';
import { HomeShowcase } from '../components/HomeShowcase';
import { ProductTour } from '../components/ProductTour';

function RemoteSection({ language }: { language: Language }) {
  const t = copy(language);
  const remote = features.find(feature => feature.slug === 'remote-workspace')!;
  return (
    <section className="shell remote-inner">
      <div className="remote-copy">
        <p className="eyebrow">{t.home.remoteLabel}</p>
        <h2>{t.home.remoteTitle}</h2>
        <p>{t.home.remoteBody}</p>
        <div className="cta-actions">
          <Button size="large" href={LINKS.web}>
            {t.common.web}<ArrowUpRight size={16} aria-hidden="true" />
          </Button>
          <a className="text-link" href={href(language, 'features/remote-workspace/')}>
            {t.home.remoteLink}<ArrowRight size={16} aria-hidden="true" />
          </a>
        </div>
        <small>{t.home.remoteNote}</small>
      </div>
      <div className="remote-screen">
        <Screenshot language={language} name={remote.image} alt={featureImageAlt(remote, language)}
          sizes="(max-width: 840px) 88vw, 600px" />
      </div>
    </section>
  );
}

function ToolsSection({ language }: { language: Language }) {
  const t = copy(language);
  const picks = features.filter(feature => ['conversations', 'providers', 'skills'].includes(feature.slug));
  return (
    <section className="tools-section shell">
      <div className="section-heading">
        <h2>{ui(language, 'related')}</h2>
        <a className="text-link" href={href(language, 'features/')}>
          {t.common.all}<ArrowUpRight size={18} aria-hidden="true" />
        </a>
      </div>
      <div className="feature-grid">
        {picks.map(feature => <FeatureCard feature={feature} language={language} visual key={feature.slug} />)}
      </div>
      <div className="open-source-banner">
        <Github size={32} strokeWidth={1.6} aria-hidden="true" />
        <div>
          <h3>{ui(language, 'openCodeTitle')}</h3>
          <p>{ui(language, 'openCodeBody')}</p>
        </div>
        <a className="text-link" href={LINKS.repository}>
          GitHub<ArrowUpRight size={18} aria-hidden="true" />
        </a>
      </div>
    </section>
  );
}

export function Home({ language }: { language: Language }) {
  return (
    <>
      <HomeHero language={language} />
      <ProductTour language={language} />
      <HomeShowcase language={language} />
      <RemoteSection language={language} />
      <ToolsSection language={language} />
      <div className="shell">
        <Faq items={homeFaqs[language]} title={copy(language).home.faqTitle} />
      </div>
      <ClosingCta language={language} />
    </>
  );
}
