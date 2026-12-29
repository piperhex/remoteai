import {
  fetchResetCredits, loadAccounts, loadAccountTokenUsage, loadLocalProxyStatus, loadProviders,
  loadProviderTokenUsage, queryProviderBalance, queryProviderUsage, refreshAccountUsage,
  subscribeToBackendEvents, subscribeToProviderBalance, subscribeToProviderEvents, subscribeToTokenUsageChanges,
} from '../api/backend';
import { quotaDisplayApi, type QuotaAverage, type QuotaDisplayStatus } from '../api/quotaDisplay';
import type {
  Account, AccountTokenUsageTotals, LocalProxyStatus, Provider, ProviderBalance, ProviderTokenUsageTotals, UsageSummary,
} from '../types';
import { findProviderTokenUsage } from '../utils/providerTokenUsage';
import {
  finiteUsage, quotaWindow, UNAVAILABLE_PET_USAGE,
  type PetBalanceAmount, type PetBalanceState, type PetUsageSnapshot, type PetUsageSource,
} from '../../../../shared/companionPet/usage';

const SNAPSHOT_TTL_MS = 15_000;
const USAGE_TTL_MS = 60_000;
const BALANCE_TTL_MS = 5 * 60_000;
const RETRY_TTL_MS = 30_000;
const MAX_SNAPSHOT_ATTEMPTS = 3;

interface CachedResult<T> {
  value: T | null;
  failed: boolean;
}

/** Cache only one active identity per resource; no polling is started by the service itself. */
class UsageCache<T> {
  private entry?: { key: string; until: number; result: CachedResult<T> };
  private revision = 0;

  clear() { this.revision += 1; this.entry = undefined; }

  publish(key: string, ttl: number, value: T) {
    this.revision += 1;
    this.entry = { key, until: Date.now() + ttl, result: { value, failed: false } };
  }

  async query(key: string, ttl: number, force: boolean, fetch: () => Promise<T>): Promise<CachedResult<T>> {
    if (!force && this.entry?.key === key && this.entry.until > Date.now()) return this.entry.result;
    const revision = this.revision;
    const result = await fetch().then(value => ({ value, failed: false }))
      .catch(() => ({ value: null, failed: true }));
    if (revision === this.revision) {
      this.entry = { key, until: Date.now() + (result.failed ? RETRY_TTL_MS : ttl), result };
    }
    return result;
  }
}

interface RoutingContext {
  accounts: Account[];
  provider: Provider | undefined;
  proxy: LocalProxyStatus | null;
  account: Account | undefined;
  average: QuotaDisplayStatus | null;
}

async function readRoutingContext(): Promise<RoutingContext> {
  const [accounts, providers, proxy] = await Promise.all([
    loadAccounts(), loadProviders(), loadLocalProxyStatus().catch(() => null),
  ]);
  const provider = providers.find(item => item.active);
  const account = accounts.find(item => item.active && item.accountSource !== 'claudeCode');
  const average = account && !provider && proxy && !proxy.activeProviderGroup && !proxy.concurrentAccountRoutingEnabled
    ? await quotaDisplayApi.load().catch(() => null) : null;
  return { accounts, provider, proxy, account, average };
}

const eligibleAccounts = (context: RoutingContext) => context.accounts.filter(account => account.autoSwitchEnabled
  && (!context.proxy?.concurrentAccountGroup || account.group === context.proxy.concurrentAccountGroup));

async function refreshRoutingAccounts(context: RoutingContext) {
  if (context.proxy?.concurrentAccountRoutingEnabled || context.average?.enabled) {
    const accounts = context.proxy?.concurrentAccountRoutingEnabled ? eligibleAccounts(context) : context.accounts;
    await Promise.allSettled(accounts.map(account => refreshAccountUsage(account.id)));
  } else if (context.account && !context.provider) {
    await refreshAccountUsage(context.account.id);
  }
}

function todayStartTimestamp() {
  const today = new Date();
  return new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() / 1000;
}

function concurrentTotals(accounts: Account[], totals: AccountTokenUsageTotals[] | null) {
  if (!totals) return { tokens: null, cost: null };
  let tokens = 0;
  let cost = 0;
  for (const account of accounts) {
    const total = totals.find(item => account.accountId?.trim() && item.accountId?.trim() === account.accountId.trim())
      ?? totals.find(item => account.email.trim() && item.accountEmail?.trim().toLowerCase()
        === account.email.trim().toLowerCase());
    tokens += total?.totalTokens ?? 0;
    cost += total?.estimatedCost ?? 0;
  }
  return { tokens: finiteUsage(tokens), cost: finiteUsage(cost) };
}

function balancePresentation(provider: Provider, result: CachedResult<ProviderBalance>): {
  balance: PetBalanceAmount[]; balanceState: PetBalanceState; apiUnlimited?: boolean;
} {
  const balance = result.value;
  if (!provider.balancePlatform) return { balance: [], balanceState: 'unconfigured' };
  if (result.failed) return { balance: [], balanceState: 'failed' };
  if (!balance || (balance.apiUnlimited && provider.balancePlatform === 'deepSeek')) {
    return { balance: [], balanceState: 'unavailable' };
  }
  const amounts = balance.balanceItems?.length ? balance.balanceItems : [
    { amount: balance.apiUnlimited ? null : balance.apiAmount, unit: balance.apiUnit },
    { amount: balance.walletAmount, unit: balance.walletUnit },
  ];
  const items = amounts.flatMap(item => {
    return typeof item.amount === 'number' && Number.isFinite(item.amount)
      ? [{ amount: item.amount, unit: item.unit }] : [];
  });
  return { balance: items, balanceState: items.length ? 'available'
    : balance.apiUnlimited ? 'unlimited' : 'unavailable',
  ...(items.length && balance.apiUnlimited && !balance.balanceItems?.length ? { apiUnlimited: true } : {}) };
}

function quotaSnapshot(usage: UsageSummary | undefined, credits: number | null, provider?: string): PetUsageSnapshot {
  return { kind: 'quota', primary: quotaWindow(usage?.primary), secondary: quotaWindow(usage?.secondary),
    credits, ...(provider && { provider }) };
}

function averageSnapshot(average: QuotaAverage | null, accountCount: number): PetUsageSnapshot {
  return { kind: 'quota', primary: quotaWindow(average?.usage.primary), secondary: quotaWindow(average?.usage.secondary),
    credits: null, average: { primary: average?.primaryAccounts ?? 0, secondary: average?.secondaryAccounts ?? 0,
      total: average?.totalAccounts ?? accountCount, stale: average?.stale ?? true } };
}

const creditCache = new UsageCache<number>();
const balanceCache = new UsageCache<ProviderBalance>();
const upstreamCache = new UsageCache<UsageSummary>();
const accountTotalsCache = new UsageCache<AccountTokenUsageTotals[]>();
const providerTotalsCache = new UsageCache<ProviderTokenUsageTotals[]>();

async function readConcurrent(context: RoutingContext, force: boolean): Promise<PetUsageSnapshot> {
  const accounts = eligibleAccounts(context);
  const providers = context.provider ? [context.provider] : [];
  const start = todayStartTimestamp();
  const totals = await accountTotalsCache.query(JSON.stringify([start, context.provider?.id]), USAGE_TTL_MS,
    force, () => loadAccountTokenUsage(start, providers));
  return { kind: 'concurrent', accounts: accounts.length, ...concurrentTotals(accounts, totals.value) };
}

async function readProvider(provider: Provider, force: boolean): Promise<PetUsageSnapshot> {
  const start = todayStartTimestamp();
  const [balance, totals] = await Promise.all([
    provider.balancePlatform ? balanceCache.query(provider.id, BALANCE_TTL_MS, force,
      () => queryProviderBalance(provider.id)) : Promise.resolve({ value: null, failed: false }),
    providerTotalsCache.query(String(start), USAGE_TTL_MS, force, () => loadProviderTokenUsage(start)),
  ]);
  const usage = totals.value && findProviderTokenUsage(provider, totals.value);
  return { kind: 'provider', name: provider.name, model: provider.model, ...balancePresentation(provider, balance),
    todayTokens: totals.failed ? null : finiteUsage(usage?.todayTokens ?? 0),
    totalTokens: totals.failed ? null : finiteUsage(usage?.totalTokens ?? 0) };
}

async function readSnapshot(force: boolean): Promise<PetUsageSnapshot> {
  let context = await readRoutingContext();
  if (force && (context.proxy?.concurrentAccountRoutingEnabled || context.average?.enabled
    || (context.account && !context.provider))) {
    await refreshRoutingAccounts(context);
    context = await readRoutingContext();
  }
  watchBalance(!context.proxy?.concurrentAccountRoutingEnabled && context.provider?.kind === 'custom'
    && context.provider.balancePlatform ? context.provider.id : undefined);
  if (context.proxy?.concurrentAccountRoutingEnabled) return readConcurrent(context, force);
  if (context.provider?.kind === 'custom') return readProvider(context.provider, force);
  if (context.provider?.kind === 'openai') {
    const provider = context.provider;
    const result = await upstreamCache.query(provider.id, USAGE_TTL_MS, force, () => queryProviderUsage(provider.id));
    return quotaSnapshot(result.value ?? undefined, null, provider.name);
  }
  if (context.average?.enabled) return averageSnapshot(context.average.average, context.accounts.length);
  if (!context.account) return UNAVAILABLE_PET_USAGE;
  const account = context.account;
  const credits = await creditCache.query(account.id, BALANCE_TTL_MS, force,
    async () => (await fetchResetCredits(account.id)).credits.length);
  return quotaSnapshot(account.usage, credits.value);
}

let snapshotCache: { value: PetUsageSnapshot; until: number } | undefined;
let pending: { promise: Promise<PetUsageSnapshot>; force: boolean } | undefined;
let revision = 0;
const listeners = new Set<() => void>();
let detach: (() => void) | undefined;
let usageChanged = false;
let balanceWatch: { id: string; stop: () => void } | undefined;

function watchBalance(id?: string) {
  if (balanceWatch?.id === id) return;
  balanceWatch?.stop();
  balanceWatch = undefined;
  if (!id || !listeners.size) return;
  const stop = subscribeToProviderBalance(id, value => {
    if (balanceWatch?.stop !== stop) return;
    balanceCache.publish(id, BALANCE_TTL_MS, value);
    invalidateSnapshot();
    if (!pending?.force) notify();
  });
  balanceWatch = { id, stop };
}

function notify() {
  listeners.forEach(listener => listener());
}

function invalidateSnapshot() {
  revision += 1;
  snapshotCache = undefined;
}

/** An account or provider change may invalidate the routing context while its quota is being read. */
async function currentSnapshot(force: boolean): Promise<PetUsageSnapshot> {
  for (let attempt = 0; attempt < MAX_SNAPSHOT_ATTEMPTS; attempt++) {
    const startedRevision = revision;
    try {
      // The retry is read-only: account refreshes must not run again because the route changed.
      const value = await readSnapshot(force && attempt === 0);
      if (startedRevision !== revision) continue;
      snapshotCache = { value, until: Date.now() + SNAPSHOT_TTL_MS };
      return value;
    } catch (error) {
      if (startedRevision === revision) throw error;
    }
  }
  throw new Error('Pet usage routing changed during refresh');
}

function readUsage(force: boolean): Promise<PetUsageSnapshot> {
  if (pending) {
    return !force || pending.force ? pending.promise
      : pending.promise.then(() => readUsage(true), () => readUsage(true));
  }
  if (!force && snapshotCache && snapshotCache.until > Date.now()) return Promise.resolve(snapshotCache.value);
  const promise = currentSnapshot(force).finally(() => {
    pending = undefined;
    if (usageChanged) {
      usageChanged = false;
      invalidateSnapshot();
      notify();
    }
  });
  pending = { promise, force };
  // Other active viewers should also receive the result of an explicit refresh.
  if (force) void promise.then(notify, () => undefined);
  return promise;
}

function listen() {
  const changed = () => { invalidateSnapshot(); notify(); };
  const providerChanged = () => {
    watchBalance();
    balanceCache.clear(); upstreamCache.clear(); accountTotalsCache.clear(); providerTotalsCache.clear(); changed();
  };
  const statsChanged = () => {
    accountTotalsCache.clear();
    providerTotalsCache.clear();
    // Conflate changes during a slow read, keeping the final token update even inside the TTL.
    if (pending) usageChanged = true;
    else changed();
  };
  const stops = [subscribeToBackendEvents(changed, changed),
    subscribeToProviderEvents(providerChanged), subscribeToTokenUsageChanges(statsChanged)];
  const quotaChange = 'quota-display-preference-changed';
  window.addEventListener(quotaChange, changed);
  return () => { stops.forEach(stop => stop()); window.removeEventListener(quotaChange, changed); };
}

function subscribe(listener: () => void) {
  const receive = () => listener();
  if (!listeners.size) {
    // Events while detached were not observed. Reopen from the current local routing state.
    invalidateSnapshot();
    accountTotalsCache.clear();
    providerTotalsCache.clear();
    detach = listen();
  }
  listeners.add(receive);
  return () => {
    if (!listeners.delete(receive) || listeners.size) return;
    watchBalance();
    detach?.();
    detach = undefined;
  };
}

export const desktopPetUsageSource: PetUsageSource = {
  read: () => readUsage(false), refresh: () => readUsage(true), subscribe,
};
