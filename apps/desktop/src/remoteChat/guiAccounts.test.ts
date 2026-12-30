// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { readGuiAccounts, selectGuiAccount } from './guiAccounts';
import { ChatOperations } from './operations';

vi.mock('../api/backend', () => ({ isHostedWebApp: false, isDesktopApp: false, invoke: vi.fn(), hasLocalBackend: false }));
vi.mock('../../../../shared/platform/localBackend', async () => await import('../api/backend'));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { connect: vi.fn(), request: vi.fn(), respond: vi.fn() } }));
beforeEach(() => vi.resetAllMocks());

it('reads the independent GUI account and sends only picker fields from this computer', async () => {
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === 'codex_gui_account_selection') return { kind: 'account', id: 'gui' };
    if (command === 'get_local_proxy_status') return { running: false };
    if (command === 'list_accounts') return [
      { id: 'global', email: 'global@example.test', active: true, localProxyCompatible: true,
        privateDetails: { password: 'private' }, codexAccessToken: 'secret' },
      { id: 'gui', email: 'gui@example.test', note: '工作', plan: 'pro', active: false,
        localProxyCompatible: true, usage: {
          primary: { remainingPercent: 82.4 }, secondary: { remainingPercent: 0 },
        } },
    ];
    if (command === 'list_providers') return [{ id: 'provider', name: 'Provider', model: 'model', apiKey: 'secret',
      baseUrl: 'https://api.example.test/v1?key=secret', marketSource: { id: 'market', page: {
        url: 'https://www.example.test/account?token=secret', query: 'privateDetails=secret',
        headers: { Authorization: 'Bearer secret' },
      } } }];
    if (command === 'list_aggregate_apis') return [];
    throw new Error('Unexpected command');
  });
  const snapshot = await readGuiAccounts();
  expect(snapshot.running).toBe(true);
  expect(invoke).not.toHaveBeenCalledWith('get_local_proxy_status');
  expect(snapshot.selection).toEqual({ kind: 'account', id: 'gui' });
  expect(snapshot.choices).toEqual([
    { kind: 'account', id: 'global', name: 'global@example.test',
      detail: '套餐未知 · 主剩余 — · 次剩余 —', plan: '套餐未知', primaryRemainingPercent: null,
      secondaryRemainingPercent: null, available: true },
    { kind: 'account', id: 'gui', name: 'gui@example.test',
      detail: 'pro · 主剩余 82% · 次剩余 0%', plan: 'pro', primaryRemainingPercent: 82.4,
      secondaryRemainingPercent: 0, searchDetail: '工作', available: true },
    { kind: 'provider', id: 'provider', name: 'Provider', websiteUrl: 'https://www.example.test',
      detail: '钱包余额 暂无余额', searchDetail: 'model', available: true },
  ]);
  expect(JSON.stringify(snapshot)).not.toMatch(/secret|privateDetails|password|apiKey/);
});

it.each([null, {}, { kind: 'none' }, { kind: 'account', id: '' },
  { kind: 'provider', id: ' ' }, { kind: 'account', id: 'x'.repeat(161) },
  { kind: 'command', id: 'anything' }])('rejects invalid selection %j before IPC', async (value) => {
  await expect(selectGuiAccount(value)).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it('retries a mobile switch exactly once and never changes the global account', async () => {
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const operations = new ChatOperations();
  const request = { kind: 'request' as const, id: 'switch:1', method: 'request' as const,
    body: { operation: 'guiAccountSelect', selection: { kind: 'account', id: 'gui', ignored: 'extra' } } };
  const pending = operations.execute(request);
  const retried = operations.execute(request);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('codex_gui_switch_account',
    { selection: { kind: 'account', id: 'gui' } });
  finish({ kind: 'account', id: 'gui' });
  expect(await retried).toEqual(await pending);
});

it('supports selecting a GUI provider through the same isolated command', async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: 'provider', id: 'provider' });
  await expect(selectGuiAccount({ kind: 'provider', id: 'provider' }))
    .resolves.toEqual({ kind: 'provider', id: 'provider' });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('codex_gui_switch_account',
    { selection: { kind: 'provider', id: 'provider' } });
});

it('lets remote clients select aggregates without converting them to providers', async () => {
  vi.mocked(invoke).mockResolvedValue({ kind: 'aggregate', id: 'pool' });
  await expect(selectGuiAccount({ kind: 'aggregate', id: 'pool' }))
    .resolves.toEqual({ kind: 'aggregate', id: 'pool' });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('codex_gui_switch_account',
    { selection: { kind: 'aggregate', id: 'pool' } });
});

it('publishes aggregate availability without exposing member settings', async () => {
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === 'codex_gui_account_selection') return { kind: 'aggregate', id: 'pool' };
    if (command === 'list_aggregate_apis') return [{ id: 'pool', name: 'Pool', model: 'shared',
      enabled: true, memberModels: { private: 'deployment' }, failoverPolicy: { enabled: true } }];
    return [];
  });
  expect((await readGuiAccounts()).choices).toEqual([
    { kind: 'aggregate', id: 'pool', name: 'Pool', detail: 'shared', available: true },
  ]);
});

it('publishes selectable Claude defaults without exposing credentials or changing Codex routing', async () => {
  const id = `claude_${'a'.repeat(32)}`;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === 'codex_gui_account_selection') return { kind: 'provider', id: 'codex-provider' };
    if (command === 'list_accounts') return [{ id, accountSource: 'claudeCode', active: true,
      email: 'claude@example.test', plan: 'Pro', localProxyCompatible: false,
      privateDetails: { password: 'private' }, oauth: { accessToken: 'secret' } }];
    return [];
  });
  const snapshot = await readGuiAccounts();
  expect(snapshot.selection).toEqual({ kind: 'provider', id: 'codex-provider' });
  expect(snapshot.choices[0]).toMatchObject({ id, accountSource: 'claudeCode', active: true,
    available: true, detail: 'Claude Code · Pro' });
  expect(JSON.stringify(snapshot)).not.toMatch(/privateDetails|password|oauth|secret/);
  vi.mocked(invoke).mockClear();
  await expect(selectGuiAccount({ kind: 'account', id })).resolves.toEqual({ kind: 'account', id });
  expect(invoke).toHaveBeenCalledExactlyOnceWith('claude_account_request', { request: { action: 'activate', id } });
});

it('propagates Claude switch failures without changing the Codex account', async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error('client.officialAccounts.authOverride'));
  await expect(selectGuiAccount({ kind: 'account', id: `claude_${'b'.repeat(32)}` })).rejects.toThrow('authOverride');
  expect(vi.mocked(invoke).mock.calls.map(([command]) => command)).toEqual(['claude_account_request']);
});

it.each(['account', 'provider', 'aggregate'] as const)(
  'switches Claude back to a %s proxy source before clearing its native default', async kind => {
    const selection = { kind, id: 'proxy' };
    vi.mocked(invoke).mockResolvedValue(selection);
    await expect(selectGuiAccount({ ...selection, engine: 'claude' })).resolves.toEqual(selection);
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ['codex_gui_switch_account', { selection }],
      ['claude_account_request', { request: { action: 'deactivate' } }],
    ]);
  });

it('keeps the native Claude default when the proxy switch is rejected', async () => {
  vi.mocked(invoke).mockRejectedValueOnce(new Error('unavailable'));
  await expect(selectGuiAccount({ kind: 'provider', id: 'missing', engine: 'claude' })).rejects.toThrow('unavailable');
  expect(invoke).toHaveBeenCalledExactlyOnceWith('codex_gui_switch_account',
    { selection: { kind: 'provider', id: 'missing' } });
});

it('rejects an invalid engine before switching accounts', async () => {
  await expect(selectGuiAccount({ kind: 'account', id: 'proxy', engine: 'unknown' })).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it.each(['codex', 'claude', 'gemini'] as const)('selects one Antigravity account for %s', async engine => {
  const selection = { kind: 'provider', id: `antigravity_${'c'.repeat(32)}` };
  vi.mocked(invoke).mockResolvedValue(selection);
  await expect(selectGuiAccount({ ...selection, engine })).resolves.toEqual(selection);
  expect(invoke).toHaveBeenNthCalledWith(1, 'codex_gui_switch_account', { selection });
  if (engine === 'claude') {
    expect(invoke).toHaveBeenNthCalledWith(2, 'claude_account_request', { request: { action: 'deactivate' } });
  } else expect(invoke).toHaveBeenCalledTimes(1);
});

it('publishes Antigravity picker metadata without account credentials', async () => {
  const id = `antigravity_${'c'.repeat(32)}`;
  vi.mocked(invoke).mockImplementation(async command => {
    if (command === 'codex_gui_account_selection') return { kind: 'provider', id };
    if (command === 'list_providers') return [{ id, name: 'Antigravity · user@example.test',
      model: 'gemini-test', oauth: { accessToken: 'private-token' } }];
    return [];
  });
  const snapshot = await readGuiAccounts();
  expect(snapshot.choices[0]).toMatchObject({ kind: 'provider', id, available: true });
  expect(JSON.stringify(snapshot)).not.toMatch(/oauth|private-token|accessToken/);
});

it('does not retain completed model status polls or account lists in the remote retry cache', async () => {
  const operations = new ChatOperations();
  const request = { action: 'status', runId: '0f980746-e1e0-4ec8-89ce-6d68765442c9' };
  const rpc = { kind: 'request' as const, id: 'check:read', method: 'request' as const,
    body: { operation: 'modelFingerprint', request } };
  vi.mocked(invoke).mockResolvedValueOnce({ phase: 'running' }).mockResolvedValueOnce({ phase: 'complete' });
  expect((await operations.execute(rpc)).data).toEqual({ phase: 'running' });
  expect((await operations.execute(rpc)).data).toEqual({ phase: 'complete' });
  const list = { ...rpc, id: 'check:list', body: { ...rpc.body, request: { action: 'list' } } };
  vi.mocked(invoke).mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'added' }]);
  expect((await operations.execute(list)).data).toEqual([]);
  expect((await operations.execute(list)).data).toEqual([{ id: 'added' }]);
});

it('forwards one model check per remote request even when a response is retried', async () => {
  const operations = new ChatOperations();
  const request = { action: 'start', runId: '0f980746-e1e0-4ec8-89ce-6d68765442c9',
    target: { kind: 'provider', id: 'saved', model: 'chosen' } };
  const rpc = { kind: 'request' as const, id: 'check:1', method: 'request' as const,
    body: { operation: 'modelFingerprint', request } };
  vi.mocked(invoke).mockResolvedValue({ phase: 'running' });
  const [initial, retry] = await Promise.all([operations.execute(rpc), operations.execute(rpc)]);
  expect(initial).toEqual({ kind: 'response', id: rpc.id, data: { phase: 'running' } });
  expect(retry).toEqual(initial);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('model_fingerprint_request', { request });
});

it.each(['activate', 'deactivate'] as const)(
  'forwards one external Antigravity %s request per remote action without switching Agent Hub', async action => {
    const operations = new ChatOperations();
    const request = { action, id: `antigravity_${'d'.repeat(32)}` };
    const rpc = { kind: 'request' as const, id: 'account:1', method: 'request' as const,
      body: { operation: 'antigravityAccounts', request } };
    vi.mocked(invoke).mockResolvedValue(null);
    const [initial, retry] = await Promise.all([operations.execute(rpc), operations.execute(rpc)]);
    expect(initial).toEqual({ kind: 'response', id: rpc.id, data: null });
    expect(retry).toEqual(initial);
    expect(invoke).toHaveBeenCalledExactlyOnceWith('antigravity_account_request', { request });
  });
