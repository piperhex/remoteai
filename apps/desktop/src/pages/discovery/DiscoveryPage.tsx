import { useId } from 'react';
import { ArrowRight, Compass } from 'lucide-react';
import { DiscoveryCard } from '../../../../../shared/navigation/DiscoveryCard';
import { badgeCount } from '../../../../../shared/webhooks/pending';
import { DESKTOP_QUERY } from '../../../../../shared/layout/useDesktopLayout';
import { displayText } from '../../../../../shared/localization/messages';
import { hasLocalBackend, invoke, isHostedWebApp } from '../../../../../shared/platform/localBackend';
import type { Translate } from '../../i18n';
import { discoveryTools, type DiscoveryTool } from './tools';
import type { DiscoveryPins } from './useDiscoveryPins';
import styles from './DiscoveryPage.module.less';

interface DiscoveryPageProps {
  pins: DiscoveryPins;
  webhookPending?: number;
  onOpen: (tool: DiscoveryTool) => void;
  t: Translate;
}

export function DiscoveryPage({ pins, onOpen, t, webhookPending = 0 }: DiscoveryPageProps) {
  const heading = useId();
  const openCard = (card: DiscoveryTool) => {
    onOpen(card);
    // The discovery analytics contract only accepts its published list of card IDs.
    if (!hasLocalBackend || card === 'tablet-display' || card === 'android-display' || card === 'presentations' || card === 'webhooks') return;
    const args = isHostedWebApp ? { card, mobile: !window.matchMedia(DESKTOP_QUERY).matches } : { card };
    // Reporting must never delay navigation, even if the server is offline or still on an older version.
    void invoke('report_discovery_click', args).catch(() => undefined);
  };
  return <section className={styles.page} aria-labelledby={heading}>
    <header>
      <h1 id={heading}><Compass size={21} aria-hidden="true" />{displayText('client.discovery.title')}</h1>
      <p>{t('discovery.sidebarHint')}</p>
    </header>
    <div className={styles.grid}>
      {discoveryTools.map(({ page, image, label }) => {
        const pinned = pins.pinned.includes(page);
        const name = label(t);
        const count = page === 'webhooks' ? badgeCount(webhookPending) : 0;
        return <DiscoveryCard key={page} name={name} pinned={pinned} onToggle={() => pins.toggle(page)}
          actionLabel={t(pinned ? 'discovery.remove' : 'discovery.add')}>
          <button className={styles.card} type="button" onClick={() => openCard(page)} aria-keyshortcuts="Shift+F10"
            aria-description={count ? String(count) : undefined}>
            <img className={styles.art} src={image} alt="" draggable={false} />
            {count > 0 && <span className={styles.pending} aria-hidden="true">{count}</span>}
            <span className={styles.caption}>
              <strong>{name}</strong><ArrowRight size={18} aria-hidden="true" />
            </span>
          </button>
        </DiscoveryCard>;
      })}
    </div>
  </section>;
}
