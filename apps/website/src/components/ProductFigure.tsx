import { Fragment, useRef, type MouseEvent } from 'react';
import { ArrowRight, Check, Command, Expand, ExternalLink, Monitor, MousePointer2, X } from 'lucide-react';
import { copy } from '@remoteai/i18n/website-content/copy';
import { featureImageAlt } from '@remoteai/i18n/website-content/features';
import type { Feature, Language } from '@remoteai/i18n/website-content/types';
import { ui } from '@remoteai/i18n/website-content/ui-text';
import { asset } from '../lib/site';
import screenshots from '../lib/screenshots.json';

interface Photo {
  name: string;
  alt: string;
  priority?: boolean;
  sizes?: string;
}

const dimensions: Record<string, number[]> = screenshots;

export function ProductImage({ name, alt, priority = false, sizes = '(max-width: 800px) 95vw, 1200px' }: Photo) {
  const [width, height] = dimensions[name];
  const src = asset(`${name}.webp`);
  return (
    <img
      src={src}
      alt={alt}
      width={width}
      height={height}
      srcSet={width > 800 ? `${asset(`${name}-small.webp`)} 800w, ${src} ${width}w` : undefined}
      sizes={sizes}
      loading={priority ? 'eager' : 'lazy'}
      {...(priority ? { fetchpriority: 'high' } : {})}
      decoding="async"
    />
  );
}

export function Screenshot({ language, ...photo }: Photo & { language: Language }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const src = asset(`${photo.name}.webp`);
  function open(event: MouseEvent<HTMLAnchorElement>) {
    if (!dialog.current?.showModal || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    dialog.current.showModal();
  }
  return (
    <>
      <a className="screenshot" href={src} onClick={open} aria-label={ui(language, 'zoom', { title: photo.alt })}>
        <ProductImage {...photo} />
        <span className="zoom-corner"><Expand size={16} aria-hidden="true" /></span>
      </a>
      <dialog className="preview" ref={dialog} aria-label={photo.alt}
        onClick={event => { if (event.target === dialog.current) dialog.current?.close(); }}>
        <div className="preview-tools">
          <a href={src} target="_blank" rel="noopener noreferrer">
            {ui(language, 'fullSize')} <ExternalLink size={15} aria-hidden="true" />
          </a>
          <button type="button" aria-label={ui(language, 'close')} onClick={() => dialog.current?.close()}>
            <X size={22} aria-hidden="true" />
          </button>
        </div>
        <img src={src} alt={photo.alt} loading="lazy" />
      </dialog>
    </>
  );
}

function ComputerIllustration({ language }: { language: Language }) {
  const labels = [ui(language, 'computerGoal'), ui(language, 'computerOperate'), ui(language, 'computerCheck')];
  const icons = [Command, MousePointer2, Check];
  return (
    <div className="computer-art" role="img" aria-label={labels.join(' → ')}>
      <div className="computer-art-title">
        <Monitor size={28} />
        <span>Computer Use</span>
      </div>
      <div className="computer-art-flow">
        {labels.map((label, index) => {
          const Icon = icons[index];
          return (
            <Fragment key={label}>
              {index > 0 && <ArrowRight size={18} aria-hidden="true" />}
              <div className="computer-art-step">
                <span className="step-index">0{index + 1}</span>
                <Icon size={38} strokeWidth={1.4} />
                <strong>{label}</strong>
              </div>
            </Fragment>
          );
        })}
      </div>
      <p>{ui(language, 'computerCaption')}</p>
    </div>
  );
}

export function ProductFigure({
  feature,
  language,
  priority = false,
}: {
  feature: Feature;
  language: Language;
  priority?: boolean;
}) {
  const diagram = feature.imageKind === 'diagram';
  return (
    <figure className={`product-figure ${feature.imageKind ?? 'capture'}`}>
      <div className="figure-surface">
        {diagram ? <ComputerIllustration language={language} /> : (
          <Screenshot language={language} name={feature.image} alt={featureImageAlt(feature, language)}
            priority={priority} />
        )}
      </div>
      <figcaption>{copy(language).common[diagram ? 'diagram' : 'screenshot']}</figcaption>
    </figure>
  );
}
