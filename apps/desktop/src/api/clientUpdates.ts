import { listenGuiEvent } from '../../../../shared/conversation/backendEvents';
import { isInboxStatus, type InboxUnread } from '../../../../shared/mailbox/inboxUnread';
import { hasLocalBackend, invoke, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { ClientUpdatesConnection } from '../../../../shared/realtime/clientUpdates';
import { clearClientUpdates, publishClientUpdate } from '../../../../shared/realtime/topicStore';
import { validCurrency } from '../utils/currencyDisplay';
import { refreshTokenCostCurrencyRate } from '../utils/tokenCost';
import { applyTokenCostPresets } from '../utils/tokenCostPresets';
import type { CloudCurrencyRates } from '../types';
import { includeBaseCurrency } from './backend';

const publicTopics = [
  'announcement', 'notifications', 'faqs', 'currency-rates', 'token-cost-presets',
  'title-settings', 'update-sharing', 'releases', 'codex-status',
];

interface Scope { baseUrl: string; userId: string | null }
interface ClientUpdate extends Scope { topic: string; data: unknown; sequence: number }

function publish(topic: string, data: unknown) {
  if (topic === 'token-cost-presets' && !applyTokenCostPresets(data)) return;
  if (topic === 'currency-rates') {
    const rates = data as CloudCurrencyRates | null;
    if (!Array.isArray(rates?.currencies) || !rates.currencies.every(validCurrency)) return;
    const normalized = includeBaseCurrency(rates);
    refreshTokenCostCurrencyRate(normalized.currencies);
    publishClientUpdate(topic, normalized);
    return;
  }
  publishClientUpdate(topic, data);
}

/** Rust owns the authenticated socket. A renderer only sees the sanitized snapshots for its current session. */
export function startDesktopClientUpdates(scope: Scope, inbox?: InboxUnread, reloadIdentity?: () => Promise<unknown>) {
  let stopped = false;
  let stop: (() => void) | undefined;
  let resetSequence = -1;
  let newest = -1;
  let triedFallback = false;
  let retired = false;
  let replayId = 0;
  const versions = new Map<string, number>();
  const reset = (sequence: number) => {
    resetSequence = sequence;
    newest = -1;
    triedFallback = false;
    versions.clear();
    clearClientUpdates();
  };
  const retire = (sequence: number) => {
    reset(sequence);
    retired = true;
    // A different hosted tab may have changed the server or signed in/out.
    // Resolve the actual identity locally. Never derive it from a pushed payload.
    void reloadIdentity?.().catch(() => undefined);
  };
  const receive = ({ baseUrl, userId, sequence, topic, data }: ClientUpdate) => {
    if (stopped || !Number.isSafeInteger(sequence)) return;
    if (sequence <= resetSequence || sequence <= (versions.get(topic) ?? -1)) return;
    if (topic === 'invalidated') {
      if (sequence > newest) retire(sequence);
      return;
    }
    if (baseUrl !== scope.baseUrl || userId !== scope.userId) {
      // A reconnect may have missed the invalidation before this new session.
      if (topic === 'reset' && sequence > newest && !retired) retire(sequence);
      return;
    }
    if (topic === 'reset') {
      // A cached reset may arrive after the first live snapshot of the same session.
      retired = false;
      resetSequence = sequence;
      if (sequence > newest) reset(sequence);
      return;
    }
    if (retired) return;
    if (topic === 'unavailable') {
      // Never re-enter legacy mode from a stale replay or a second connection failure.
      if (sequence > newest) {
        fallback();
        newest = sequence;
      }
      return;
    }
    versions.set(topic, sequence);
    newest = Math.max(newest, sequence);
    if (topic === 'mailbox' && userId && isInboxStatus(data)) inbox?.receive(data);
    if (publicTopics.includes(topic) ||
      (userId && ['directories', 'devices', 'port-mappings', 'screen-power'].includes(topic))) publish(topic, data);
  };
  const fallback = () => {
    if (stopped || retired || triedFallback || newest >= 0) return;
    triedFallback = true;
    publishClientUpdate('unavailable', null);
    void inbox?.refresh();
  };
  if (hasLocalBackend) {
    const recover = (event?: { restarted?: boolean }) => {
      const id = ++replayId;
      // Only a different host process can restart sequence numbering.
      if (event?.restarted) { retired = false; reset(-1); }
      void invoke<ClientUpdate[]>('get_cloud_client_updates').then(cached => {
        if (id !== replayId || stopped) return;
        cached.forEach(receive);
      }).catch(() => { if (id === replayId) fallback(); });
    };
    const unsubscribe = listenGuiEvent<ClientUpdate>('cloud-client-update', receive, {
      ready: recover, unavailable: fallback,
    });
    const restored = isHostedWebApp
      ? listenGuiEvent<{ restarted?: boolean }>('hosted-events-restored', recover) : undefined;
    stop = () => { unsubscribe(); restored?.(); };
  } else if (scope.baseUrl) {
    // The browser preview has no native credentials and can subscribe to public content only.
    const socket = new ClientUpdatesConnection({
      baseUrl: scope.baseUrl, topics: publicTopics, credentials: () => ({}), fallback,
      snapshot: (topic, data) => { if (!stopped && publicTopics.includes(topic)) publish(topic, data); },
    });
    stop = () => socket.stop();
    socket.start();
  }
  return () => { stopped = true; stop?.(); clearClientUpdates(); };
}
