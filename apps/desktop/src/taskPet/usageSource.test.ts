import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account, LocalProxyStatus, Provider, ProviderBalance, UsageSummary } from '../types';
import type { PetUsageSource } from '../../../../shared/companionPet/usage';
import { PET_USAGE_READ, PET_USAGE_REFRESH } from '../../../../shared/companionPet/usage';
import { GuiToolUpdates, TOOL_WATCH } from '../../../../shared/remote-chat/toolUpdates';
import { ToolUpdateHost } from '../remoteChat/toolUpdates';

const api = vi.hoisted(() => ({
  isHostedWebApp: false,
  loadAccounts: vi.fn(), loadProviders: vi.fn(), loadLocalProxyStatus: vi.fn(),
  loadAccountTokenUsage: vi.fn(), loadProviderTokenUsage: vi.fn(), queryProviderBalance: vi.fn(),
  queryProviderUsage: vi.fn(), refreshAccountUsage: vi.fn(), fetchResetCredits: vi.fn(),
  subscribeToBackendEvents: vi.fn((_change: () => void) => vi.fn()),
  subscribeToProviderBalance: vi.fn((_id: string, _change: (balance: ProviderBalance) => void) => vi.fn()),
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
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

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

  it('subscribes to the real backend event stream when hosted in a browser', async () => {
    api.isHostedWebApp = true;
    vi.resetModules();
    source = (await import('./usageSource')).desktopPetUsageSource;
    const unsubscribe = source.subscribe?.(vi.fn());
    expect(api.subscribeToBackendEvents).toHaveBeenCalledTimes(1);
    expect(api.subscribeToProviderEvents).toHaveBeenCalledTimes(1);
    expect(api.subscribeToTokenUsageChanges).toHaveBeenCalledTimes(1);
    expect(window.addEventListener).toHaveBeenCalledWith('quota-display-preference-changed', expect.any(Function));
    unsubscribe?.();
  });

  it('uses one source for local and remote viewers, including reconnects and manual refreshes', async () => {
    vi.useFakeTimers();
    const local = vi.fn(), remote = vi.fn(), unavailable = vi.fn();
    const read = vi.fn(async () => source.read());
    const host: ToolUpdateHost = new ToolUpdateHost(read, async event => client.receive(event.params));
    const client: GuiToolUpdates = new GuiToolUpdates(async body =>
      host.handle({ kind: 'request', id: 'pet', method: 'request', body })?.data);
    const closeLocal = source.subscribe!(local);
    const closeRemote = client.watch({ operation: PET_USAGE_READ }, remote, unavailable);
    expect(read).not.toHaveBeenCalled();
    client.setConnected(true);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(remote).toHaveBeenCalledWith(expect.objectContaining({ credits: 2 }));
    expect(api.subscribeToBackendEvents).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(read).toHaveBeenCalledOnce();
    expect(api.fetchResetCredits).toHaveBeenCalledOnce();
    expect(host.handle({ kind: 'request', id: 'invalid', method: 'request', body: {
      operation: TOOL_WATCH, watchId: 'forged', input: { operation: PET_USAGE_REFRESH },
    } })?.data).toEqual({ watching: false });
    api.fetchResetCredits.mockResolvedValue({ credits: [1] });
    await source.refresh();
    await vi.advanceTimersByTimeAsync(0);
    expect(local).toHaveBeenCalledOnce();
    expect(remote).toHaveBeenLastCalledWith(expect.objectContaining({ credits: 1 }));
    expect(api.refreshAccountUsage).toHaveBeenCalledOnce();
    expect(api.fetchResetCredits).toHaveBeenCalledTimes(2);
    closeLocal();
    client.setConnected(false);
    expect(api.subscribeToBackendEvents.mock.results[0].value).toHaveBeenCalledOnce();
    api.loadAccounts.mockResolvedValue([]);
    client.setConnected(true);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
    expect(remote).toHaveBeenLastCalledWith({ kind: 'unavailable' });
    expect(api.subscribeToBackendEvents).toHaveBeenCalledTimes(2);
    expect(unavailable).not.toHaveBeenCalled();
    closeRemote();
    expect(api.subscribeToBackendEvents.mock.results[1].value).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(read).toHaveBeenCalledTimes(3);
    host.close();
  });

  it('keeps the last token event inside the display cache lifetime without requerying balances', async () => {
    api.loadProviders.mockResolvedValue([createProvider()]);
    const changed = vi.fn();
    const stop = source.subscribe!(changed);
    expect(await source.read()).toMatchObject({ todayTokens: 0 });
    api.loadProviderTokenUsage.mockResolvedValue([{ providerId: 'provider-a', todayTokens: 5, totalTokens: 15 }]);
    api.subscribeToTokenUsageChanges.mock.calls[0][0]();
    expect(changed).toHaveBeenCalledOnce();
    expect(await source.read()).toMatchObject({ todayTokens: 5, totalTokens: 15 });
    expect(api.queryProviderBalance).toHaveBeenCalledOnce();
    stop();
  });

  it('does not activate a detached pet while its usage source is loading', async () => {
    const read = vi.fn(async () => source.read());
    const send = vi.fn(async () => {});
    const host = new ToolUpdateHost(read, send);
    host.handle({ kind: 'request', id: 'pet', method: 'request', body: {
      operation: TOOL_WATCH, watchId: 'short-lived', input: { operation: PET_USAGE_READ },
    } });
    host.close();
    await vi.dynamicImportSettled();
    expect(read).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(api.subscribeToBackendEvents).not.toHaveBeenCalled();
  });

  it('uses pushed balances and ignores late credit updates after switching providers', async () => {
    api.loadProviders.mockResolvedValue([createProvider()]);
    const changed = vi.fn();
    const stop = source.subscribe!(changed);
    await source.read();
    const [id, push] = api.subscribeToProviderBalance.mock.calls[0];
    expect(id).toBe('provider-a');
    push({ apiAmount: 25, apiUnit: 'USD', apiUnlimited: false } as ProviderBalance);
    expect(changed).toHaveBeenCalledOnce();
    expect(await source.read()).toMatchObject({ balance: [{ amount: 25, unit: 'USD' }] });
    expect(api.queryProviderBalance).toHaveBeenCalledOnce();
    api.loadProviders.mockResolvedValue([]);
    api.subscribeToProviderEvents.mock.calls[0][0]();
    expect(api.subscribeToProviderBalance.mock.results[0].value).toHaveBeenCalledOnce();
    expect(await source.read()).toMatchObject({ kind: 'quota' });
    push({ apiAmount: 50, apiUnit: 'USD', apiUnlimited: false } as ProviderBalance);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(await source.read()).toMatchObject({ kind: 'quota' });
    stop();
  });
});
