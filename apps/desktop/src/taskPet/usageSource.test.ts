import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, LocalProxyStatus, Provider, UsageSummary } from '../types';
import type { PetUsageSource } from '../../../../shared/companionPet/usage';

const api = vi.hoisted(() => ({
  isHostedWebApp: false,
  loadAccounts: vi.fn(), loadProviders: vi.fn(), loadLocalProxyStatus: vi.fn(),
  loadAccountTokenUsage: vi.fn(), loadProviderTokenUsage: vi.fn(), queryProviderBalance: vi.fn(),
  queryProviderUsage: vi.fn(), refreshAccountUsage: vi.fn(), fetchResetCredits: vi.fn(),
  subscribeToBackendEvents: vi.fn((_change: () => void) => vi.fn()),
  subscribeToProviderEvents: vi.fn((_change: () => void) => vi.fn()),
  subscribeToTokenUsageChanges: vi.fn((_change: () => void) => vi.fn()), quotaDisplay: vi.fn(),
}));
vi.mock('../api/backend', () => api);
vi.mock('../api/quotaDisplay', () => ({ quotaDisplayApi: { load: api.quotaDisplay } }));

const usage: UsageSummary = {
  primary: { remainingPercent: 70, usedPercent: 30, windowMinutes: 300, resetsAt: 1_900_000_000 },
  secondary: { remainingPercent: 50, usedPercent: 50, windowMinutes: 10_080, resetsAt: 1_900_060_000 },
};
const createAccount = (id: string, fields: Partial<Account> = {}) => ({
  id, accountId: `auth-${id}`, email: `${id}@example.test`, group: 'default', active: false,
  autoSwitchEnabled: true, privateDetails: { password: 'private-secret' }, usage, ...fields,
} as Account);
const createProvider = (fields: Partial<Provider> = {}) => ({
  id: 'provider-a', name: 'Provider A', model: 'model-a', kind: 'custom', active: true,
  balancePlatform: 'newApi', baseUrl: 'https://example.test/private', hasApiKey: true, ...fields,
} as Provider);

let source: PetUsageSource;
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  api.isHostedWebApp = false;
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  api.loadAccounts.mockResolvedValue([createAccount('a', { active: true })]);
  api.loadProviders.mockResolvedValue([]);
  api.loadLocalProxyStatus.mockResolvedValue({ concurrentAccountRoutingEnabled: false } as LocalProxyStatus);
  api.quotaDisplay.mockResolvedValue({ enabled: false, average: null });
  api.fetchResetCredits.mockResolvedValue({ credits: [1, 2] });
  api.refreshAccountUsage.mockResolvedValue(undefined);
  api.loadAccountTokenUsage.mockResolvedValue([]);
  api.loadProviderTokenUsage.mockResolvedValue([]);
  api.queryProviderUsage.mockResolvedValue(usage);
  api.queryProviderBalance.mockResolvedValue({ apiAmount: 14.5, apiUnit: 'USD', apiUnlimited: false });
  source = (await import('./usageSource')).desktopPetUsageSource;
});
afterEach(() => vi.unstubAllGlobals());

describe('desktop companion usage source', () => {
  it('reads active official quota and caches display fields without leaking account details', async () => {
    const snapshot = await source.read();
    expect(snapshot).toEqual({ kind: 'quota', primary: { remaining: 70, minutes: 300, resetsAt: 1_900_000_000 },
      secondary: { remaining: 50, minutes: 10_080, resetsAt: 1_900_060_000 }, credits: 2 });
    expect(JSON.stringify(snapshot)).not.toContain('private-secret');
    expect(JSON.stringify(snapshot)).not.toContain('example.test');
    expect(await source.read()).toEqual(snapshot);
    expect(api.loadAccounts).toHaveBeenCalledTimes(1);
    expect(api.refreshAccountUsage).not.toHaveBeenCalled();
    await source.refresh();
    expect(api.refreshAccountUsage).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('uses the backend average and refreshes all accounts when that preference is active', async () => {
    api.loadAccounts.mockResolvedValue([createAccount('a', { active: true }), createAccount('b')]);
    api.quotaDisplay.mockResolvedValue({ enabled: true, average: {
      usage: { primary: { remainingPercent: 65, windowMinutes: 300 } },
      primaryAccounts: 2, secondaryAccounts: 0, totalAccounts: 2, stale: true,
    } });
    expect(await source.refresh()).toMatchObject({ kind: 'quota', primary: { remaining: 65, resetsAt: null },
      secondary: { remaining: null }, credits: null, average: { primary: 2, secondary: 0, total: 2, stale: true } });
    expect(api.refreshAccountUsage.mock.calls).toEqual([['a'], ['b']]);
    expect(api.fetchResetCredits).not.toHaveBeenCalled();
  });

  it('shows custom provider balances and both token totals without querying unrelated accounts', async () => {
    api.loadProviders.mockResolvedValue([createProvider()]);
    api.loadProviderTokenUsage.mockResolvedValue([
      { providerId: 'provider-a', provider: 'Provider A', todayTokens: 60, totalTokens: 500 },
      { provider: 'provider a', todayTokens: 40, totalTokens: 100 },
    ]);
    const snapshot = await source.refresh();
    expect(snapshot).toEqual({ kind: 'provider', name: 'Provider A', model: 'model-a',
      balance: [{ amount: 14.5, unit: 'USD' }], balanceState: 'available', todayTokens: 100, totalTokens: 600 });
    expect(JSON.stringify(snapshot)).not.toContain('private');
    expect(api.refreshAccountUsage).not.toHaveBeenCalled();
    expect(api.fetchResetCredits).not.toHaveBeenCalled();
  });

  it('marks failed provider balance and token queries unknown instead of zero', async () => {
    api.loadProviders.mockResolvedValue([createProvider()]);
    api.queryProviderBalance.mockRejectedValue(new Error('private error'));
    api.loadProviderTokenUsage.mockRejectedValue(new Error('private error'));
    expect(await source.read()).toEqual({ kind: 'provider', name: 'Provider A', model: 'model-a',
      balance: [], balanceState: 'failed', todayTokens: null, totalTokens: null });
  });

  it('preserves an unlimited API balance alongside the wallet amount', async () => {
    api.loadProviders.mockResolvedValue([createProvider()]);
    api.queryProviderBalance.mockResolvedValue({ apiUnlimited: true, walletAmount: 42, walletUnit: 'USD' });
    expect(await source.read()).toMatchObject({ kind: 'provider', balanceState: 'available',
      apiUnlimited: true, balance: [{ amount: 42, unit: 'USD' }] });
  });

  it('keeps finite negative provider balances', async () => {
    api.loadProviders.mockResolvedValue([createProvider()]);
    api.queryProviderBalance.mockResolvedValue({ apiUnlimited: false, apiAmount: -0.32, apiUnit: 'USD' });
    expect(await source.read()).toMatchObject({ kind: 'provider', balanceState: 'available',
      balance: [{ amount: -0.32, unit: 'USD' }] });
  });

  it('does not attribute a cached official account quota to an unavailable upstream provider', async () => {
    api.loadProviders.mockResolvedValue([createProvider({ kind: 'openai' })]);
    api.queryProviderUsage.mockRejectedValue(new Error('unavailable'));
    expect(await source.read()).toMatchObject({ kind: 'quota', provider: 'Provider A',
      primary: { remaining: null }, secondary: { remaining: null }, credits: null });
    expect(api.fetchResetCredits).not.toHaveBeenCalled();
  });

  it('prioritizes concurrent routing and only totals the enabled members of the selected group', async () => {
    api.loadAccounts.mockResolvedValue([createAccount('a', { active: true, group: 'team' }),
      createAccount('b', { group: 'team' }), createAccount('c', { group: 'team', autoSwitchEnabled: false }),
      createAccount('d', { group: 'other' })]);
    api.loadProviders.mockResolvedValue([createProvider()]);
    api.loadLocalProxyStatus.mockResolvedValue({ concurrentAccountRoutingEnabled: true, concurrentAccountGroup: 'team' });
    api.loadAccountTokenUsage.mockResolvedValue([{ accountId: 'auth-a', totalTokens: 80, estimatedCost: 2 },
      { accountEmail: ' B@EXAMPLE.TEST ', totalTokens: 20, estimatedCost: 1 },
      { accountId: 'auth-c', totalTokens: 900, estimatedCost: 99 }]);
    expect(await source.refresh()).toEqual({ kind: 'concurrent', accounts: 2, tokens: 100, cost: 3 });
    expect(api.refreshAccountUsage.mock.calls).toEqual([['a'], ['b']]);
    expect(api.queryProviderBalance).not.toHaveBeenCalled();
  });

  it('coalesces concurrent reads and performs a queued manual refresh exactly once', async () => {
    let finish!: (accounts: Account[]) => void;
    api.loadAccounts.mockImplementationOnce(() => new Promise<Account[]>(resolve => { finish = resolve; }));
    const first = source.read();
    expect(source.read()).toBe(first);
    const forced = [source.refresh(), source.refresh()];
    finish([createAccount('a', { active: true })]);
    await Promise.all([first, ...forced]);
    expect(api.refreshAccountUsage).toHaveBeenCalledExactlyOnceWith('a');
  });

  it('re-reads a changed provider route rather than delivering the invalidated snapshot', async () => {
    api.loadProviders.mockResolvedValue([createProvider({ kind: 'openai' })]);
    let finish!: (summary: UsageSummary) => void;
    api.queryProviderUsage.mockImplementationOnce(() => new Promise<UsageSummary>(resolve => { finish = resolve; }));
    const unsubscribe = source.subscribe?.(vi.fn());
    const reading = source.read();
    await vi.waitFor(() => expect(api.queryProviderUsage).toHaveBeenCalled());
    api.loadProviders.mockResolvedValue([]);
    api.loadAccounts.mockResolvedValue([createAccount('b', { active: true, usage: {
      ...usage, primary: { ...usage.primary!, remainingPercent: 48 },
    } })]);
    api.subscribeToProviderEvents.mock.calls[0][0]();
    finish(usage);
    expect(await reading).toMatchObject({ kind: 'quota', primary: { remaining: 48 }, credits: 2 });
    expect(api.loadAccounts).toHaveBeenCalledTimes(2);
    unsubscribe?.();
  });

  it('bounds retries if the route keeps changing while loading', async () => {
    const unsubscribe = source.subscribe?.(vi.fn());
    const change = api.subscribeToBackendEvents.mock.calls[0][0];
    api.loadAccounts.mockImplementation(async () => {
      change();
      return [createAccount('a', { active: true })];
    });
    await expect(source.read()).rejects.toThrow('Pet usage routing changed during refresh');
    expect(api.loadAccounts).toHaveBeenCalledTimes(3);
    unsubscribe?.();
  });

  it('avoids the legacy synthetic event polling when hosted in a browser', async () => {
    api.isHostedWebApp = true;
    vi.resetModules();
    source = (await import('./usageSource')).desktopPetUsageSource;
    const unsubscribe = source.subscribe?.(vi.fn());
    expect(api.subscribeToBackendEvents).not.toHaveBeenCalled();
    expect(api.subscribeToProviderEvents).not.toHaveBeenCalled();
    expect(api.subscribeToTokenUsageChanges).not.toHaveBeenCalled();
    expect(window.addEventListener).toHaveBeenCalledWith('quota-display-preference-changed', expect.any(Function));
    unsubscribe?.();
  });
});
