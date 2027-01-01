import { useState, type KeyboardEvent } from 'react';
import { ArrowRight, ArrowUpRight, ChevronRight } from 'lucide-react';
import { copy } from '@remoteai/i18n/website-content/copy';
import { featureContent, featureImageAlt, features } from '@remoteai/i18n/website-content/features';
import type { Language } from '@remoteai/i18n/website-content/types';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { href } from '../lib/site';
import { Screenshot } from './ProductFigure';
import { FeatureIcon } from './FeatureIcon';

const previewSlugs = ['codex-gui', 'task-review', 'accounts', 'token-usage', 'discover'];
const previews = previewSlugs.flatMap(slug => features.filter(feature => feature.slug === slug));

function moveTab(event: KeyboardEvent<HTMLButtonElement>, select: (index: number) => void) {
  const tabs = Array.from(event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
  const current = tabs.indexOf(event.currentTarget);
  const last = tabs.length - 1;
  const nextIndex = (current + 1) % tabs.length;
  const previousIndex = (current + last) % tabs.length;
  const positions: Record<string, number> = {
    ArrowRight: nextIndex, ArrowDown: nextIndex, ArrowLeft: previousIndex, ArrowUp: previousIndex, Home: 0, End: last,
  };
  const next = positions[event.key];
  if (next === undefined) return;
  event.preventDefault();
  select(next);
  tabs[next].focus();
}

export function HomeShowcase({ language }: { language: Language }) {
  const [selected, setSelected] = useState(0);
  const feature = previews[selected];
  const text = featureContent(feature, language);
  const t = copy(language);
  return (
    <section id="workspace" className="workspace-section shell section">
      <div className="section-heading">
        <div>
          <p className="eyebrow">{t.nav.features}</p>
          <h2>{t.home.detailsTitle}</h2>
        </div>
        <p>{t.home.detailsBody}</p>
      </div>
      <div className="showcase">
        <div className="showcase-options">
          <div className="showcase-tabs" role="tablist" aria-orientation="vertical"
            aria-label={ui(language, 'showcaseTabs')}>
            {previews.map((item, index) => (
              <button key={item.slug} type="button" role="tab" id={`preview-${item.slug}`}
                aria-selected={index === selected} aria-controls="showcase-panel" tabIndex={index === selected ? 0 : -1}
                onClick={() => setSelected(index)} onKeyDown={event => moveTab(event, setSelected)}>
                <FeatureIcon slug={item.slug} size={20} />
                {featureContent(item, language).title}
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            ))}
          </div>
          <a className="text-link" href={href(language, 'features/')}>
            {t.common.all}<ArrowRight size={16} aria-hidden="true" />
          </a>
        </div>
        <div id="showcase-panel" role="tabpanel" aria-labelledby={`preview-${feature.slug}`} tabIndex={0}>
          <Screenshot language={language} name={feature.image} alt={featureImageAlt(feature, language)}
            sizes="(max-width: 840px) 92vw, 812px" />
          <div className="stage-footer">
            <p>{text.summary}</p>
            <a className="text-link" href={href(language, `features/${feature.slug}/`)}>
              {t.common.learn}<ArrowUpRight size={16} aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
