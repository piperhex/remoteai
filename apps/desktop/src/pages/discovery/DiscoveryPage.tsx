import { useId } from 'react';
import { ArrowRight, Compass, Pin, PinOff } from 'lucide-react';
import { ThreadContextMenu } from '../../../../../shared/chat/ThreadContextMenu';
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
        const PinIcon = pinned ? PinOff : Pin;
        return <ThreadContextMenu key={page} overlayClassName={styles.cardMenu} menu={{ items: [{
          key: 'pin', icon: <PinIcon size={16} />, label: t(pinned ? 'discovery.remove' : 'discovery.add'),
          onClick: () => pins.toggle(page),
        }] }}>
          <button className={styles.card} type="button" onClick={() => onOpen(page)} aria-keyshortcuts="Shift+F10">
            <img className={styles.art} src={image} alt="" draggable={false} />
            <span className={styles.pin} data-pinned={pinned} title={pinned ? t('discovery.pinned') : undefined}>
              <Pin size={15} />
            </span>
            <span className={styles.caption}>
              <strong>{label(t)}</strong><ArrowRight size={18} aria-hidden="true" />
            </span>
          </button>
        </ThreadContextMenu>;
      })}
    </div>
  </section>;
}
