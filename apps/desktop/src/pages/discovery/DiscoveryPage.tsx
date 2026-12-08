import { useId } from 'react';
import { ArrowRight, Compass } from 'lucide-react';
import { DiscoveryCard } from '../../../../../shared/navigation/DiscoveryCard';
import { displayText } from '../../../../../shared/localization/messages';
import type { Translate } from '../../i18n';
import { discoveryTools, type DiscoveryTool } from './tools';
import type { DiscoveryPins } from './useDiscoveryPins';
import styles from './DiscoveryPage.module.less';

interface DiscoveryPageProps {
  pins: DiscoveryPins;
  onOpen: (tool: DiscoveryTool) => void;
  t: Translate;
}

export function DiscoveryPage({ pins, onOpen, t }: DiscoveryPageProps) {
  const heading = useId();
  return <section className={styles.page} aria-labelledby={heading}>
    <header>
      <h1 id={heading}><Compass size={21} aria-hidden="true" />{displayText('client.discovery.title')}</h1>
      <p>{t('discovery.sidebarHint')}</p>
    </header>
    <div className={styles.grid}>
      {discoveryTools.map(({ page, image, label }) => {
        const pinned = pins.pinned.includes(page);
        const name = label(t);
        return <DiscoveryCard key={page} name={name} pinned={pinned} onToggle={() => pins.toggle(page)}
          actionLabel={t(pinned ? 'discovery.remove' : 'discovery.add')}>
          <button className={styles.card} type="button" onClick={() => onOpen(page)} aria-keyshortcuts="Shift+F10">
            <img className={styles.art} src={image} alt="" draggable={false} />
            <span className={styles.caption}>
              <strong>{name}</strong><ArrowRight size={18} aria-hidden="true" />
            </span>
          </button>
        </DiscoveryCard>;
      })}
    </div>
  </section>;
}
