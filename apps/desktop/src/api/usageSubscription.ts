import { useEffect } from 'react';
import { listenGuiEvent } from '../../../../shared/conversation/backendEvents';
import { observeHostedConnection } from '../../../../shared/conversation/webEvents';
import { hasLocalBackend, invoke, isHostedWebApp } from '../../../../shared/platform/localBackend';
import type { ProviderBalance } from '../types';
import { publishProviderBalance } from './backend';

interface Interest { id: string; seconds: number }
interface Policy { accounts: Interest[]; providers: Interest[] }
const subscriptions = new Set<Policy>();
let transport: { update: () => void; close: () => void } | undefined;
let pending = Promise.resolve();
let scheduled = false;

function aggregate(key: keyof Policy) {
  const periods = new Map<string, number>();
  for (const subscription of subscriptions) {
    for (const { id, seconds } of subscription[key]) {
      periods.set(id, Math.min(periods.get(id) ?? seconds, seconds));
    }
  }
  return Array.from(periods, ([id, seconds]) => ({ id, seconds })).sort((a, b) => a.id.localeCompare(b.id));
}

function send(policy: Policy | null, connectionId?: string) {
  // Registration and removal must remain ordered if a view closes before IPC finishes.
  pending = pending.then(() => invoke('set_usage_subscription', { policy, connectionId }))
    .catch(() => { /* Older hosts support manual refresh only. */ });
}

function connect() {
  let closed = false;
  let listening = false;
  let connectionId: string | undefined;
  let stopObserving: (() => void) | undefined;
  let previous: string | undefined;
  const update = () => {
    if (!listening || closed || (isHostedWebApp && !connectionId)) return;
    const policy = { accounts: aggregate('accounts'), providers: aggregate('providers') };
    const key = JSON.stringify(policy);
    if (previous === key) return;
    previous = key;
    send(policy, connectionId);
  };
  const stopListening = listenGuiEvent<{ id: string; balance: ProviderBalance }>('provider-balance-updated', detail => {
    if (!closed && detail?.id && detail.balance) publishProviderBalance(detail.id, detail.balance);
  }, { ready() {
    listening = true;
    if (isHostedWebApp) {
      stopObserving = observeHostedConnection(id => { connectionId = id; previous = undefined; update(); });
    } else update();
  } });
  return { update, close() {
    closed = true;
    stopObserving?.();
    if (previous) send(null, connectionId);
    stopListening();
  } };
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    if (subscriptions.size) (transport ??= connect()).update();
    else { transport?.close(); transport = undefined; }
  });
}

/** Joining and leaving an active view changes a host-owned schedule, never a client timer. */
export function useUsageSubscription(accounts: string[], providers: string[], seconds: number | null) {
  const key = seconds && (accounts.length || providers.length) ? JSON.stringify({
    accounts: [...new Set(accounts)].sort().map(id => ({ id, seconds })),
    providers: [...new Set(providers)].sort().map(id => ({ id, seconds })),
  }) : '';
  useEffect(() => {
    if (!key || !hasLocalBackend) return;
    const subscription = JSON.parse(key) as Policy;
    subscriptions.add(subscription);
    schedule();
    return () => { subscriptions.delete(subscription); schedule(); };
  }, [key]);
}
