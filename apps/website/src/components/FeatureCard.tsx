import { ArrowRight, ArrowUpRight, Check, Command, MousePointer2 } from 'lucide-react';
import { featureContent, featureImageAlt } from '@remoteai/i18n/website-content/features';
import type { Feature, Language } from '@remoteai/i18n/website-content/types';
import { href } from '../lib/site';
import { FeatureIcon } from './FeatureIcon';
import { ProductImage } from './ProductFigure';

export function FeatureCard({
  feature,
  language,
  visual = false,
  heading: Heading = 'h3',
}: {
  feature: Feature;
  language: Language;
  visual?: boolean;
  heading?: 'h2' | 'h3';
}) {
  const content = featureContent(feature, language);
  return (
    <a
      className={`feature-card ${visual ? 'feature-card-visual' : ''}`}
      href={href(language, `features/${feature.slug}/`)}
    >
      <div className="feature-card-top">
        <span className="icon-tile">
          <FeatureIcon slug={feature.slug} />
        </span>
        <ArrowUpRight className="card-arrow" size={20} aria-hidden="true" />
      </div>
      <Heading className="feature-name">{content.title}</Heading>
      <p>{content.summary}</p>
      {visual && (
        <div className="feature-card-image">
          {feature.imageKind === 'diagram' ? (
            <div className="card-diagram" role="img" aria-label={featureImageAlt(feature, language)}>
              <Command /><ArrowRight /><MousePointer2 /><ArrowRight /><Check />
            </div>
          ) : (
            <ProductImage name={feature.image} alt={featureImageAlt(feature, language)}
              sizes="(max-width: 640px) 95vw, 460px" />
          )}
        </div>
      )}
      {!visual && <span className="card-number">/{feature.number}</span>}
    </a>
  );
}
