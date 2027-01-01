import { clientGuide, type GuideImage } from '@remoteai/i18n/website-content/guide';
import type { Language } from '@remoteai/i18n/website-content/types';
import { guidePhoto } from '../lib/guide';
import screenshots from '../lib/screenshots.json';
import { Screenshot } from './ProductFigure';

interface GuideFiguresProps {
  language: Language;
  images: GuideImage[];
  priority?: boolean;
}

export function GuideFigures({ language, images, priority = false }: GuideFiguresProps) {
  if (!images.length) return null;
  const { captions } = clientGuide(language);
  const paired = images.length > 1;
  return (
    <div className={paired ? 'guide-figures paired' : 'guide-figures'}>
      {images.map((id, index) => {
        const name = guidePhoto(id);
        const [width, height] = screenshots[name];
        // Keep small menus sharp and tall phone views within a typical laptop screen.
        const maxWidth = Math.round(Math.min(width * 0.65, 620 * width / height));
        const sizes = paired ? '(max-width: 600px) 92vw, 392px' : '(max-width: 920px) 92vw, 822px';
        return (
          <figure key={id}>
            <div className="guide-frame" style={{ maxWidth }}>
              <Screenshot language={language} name={name} alt={captions[id]} sizes={sizes}
                priority={priority && index === 0} />
            </div>
            <figcaption>{captions[id]}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}
