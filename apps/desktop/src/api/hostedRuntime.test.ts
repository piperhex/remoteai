// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hostedServer } from './hostedEvents.test.fixture';

const native = vi.hoisted(() => ({ invoke: vi.fn(), listen: vi.fn() }));
const browserCodec = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../../../../shared/remote-chat/browserPacketCompression', () => ({
  createBrowserPacketCompression: browserCodec.create,
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke, isTauri: () => true }));
vi.mock('@tauri-apps/api/event', () => ({ listen: native.listen }));
const fetcher = vi.fn();
const transport = () => import('../../../../shared/platform/localBackend');

beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks(); sessionStorage.clear(); localStorage.clear();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  vi.stubGlobal('__TAURI_INTERNALS__', {});
  vi.stubGlobal('fetch', fetcher);
  native.invoke.mockImplementation((command: string) => Promise.reject(`Command ${command} not allowed by ACL`));
  native.listen.mockResolvedValue(() => undefined);
});
afterEach(() => { vi.unstubAllGlobals(); document.head.innerHTML = ''; });

it.each(['list_accounts', 'codex_gui_cli_status'])('authenticates %s over HTTP inside a Tauri browser', async command => {
  const api = await transport();
  const stop = api.subscribeToHostedWebApiKeyRequests(request => request.resolve('fixture-lan-key'));
  fetcher.mockResolvedValueOnce(new Response('', { status: 401 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true, result: { loaded: true } })));
  try {
    await expect(api.invoke(command)).resolves.toEqual({ loaded: true });
    expect(api.isHostedWebApp).toBe(true);
    expect(api.isDesktopApp).toBe(false);
    expect(api.hasLocalBackend).toBe(true);
    expect(native.invoke).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenLastCalledWith('/__codex_switch__/api/invoke', expect.objectContaining({
      method: 'POST', headers: expect.objectContaining({ 'X-API-Key': 'fixture-lan-key' }),
      body: JSON.stringify({ command, args: {} }),
    }));
  } finally { stop(); }
});

it('subscribes to hosted events without invoking the embedded browser event plugin', async () => {
  const sockets = hostedServer((request, client) => {
    if (request.accessKey !== 'lan-secret') { client.disconnect(4001); return; }
    client.ready();
    client.batch({ cursor: { streamId: 'host', sequence: 0 }, events: [], reset: false });
  });
  const api = await transport();
  const stopPrompt = api.subscribeToHostedWebApiKeyRequests(request => request.resolve('lan-secret'));
  const { subscribeGuiEvent } = await import('../../../../shared/conversation/webEvents');
  const stop = await subscribeGuiEvent('codex-gui-event', vi.fn());
  try {
    expect(native.listen).not.toHaveBeenCalled();
    expect(native.invoke).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(sockets).toHaveLength(2);
    expect(sockets[1].url).toBe('ws://' + window.location.host + '/api/v1/hosted-events');
    expect(sockets[1].sent[0]).toEqual({ type: 'subscribe', channel: 'gui', viewedThreads: [], accessKey: 'lan-secret' });
  } finally { stop(); stopPrompt(); }
});

it('preserves native IPC for the actual application window', async () => {
  document.head.innerHTML = '';
  native.invoke.mockResolvedValue({ version: 'native' });
  const api = await transport();
  await expect(api.invoke('codex_gui_cli_status')).resolves.toEqual({ version: 'native' });
  expect(api.isDesktopApp).toBe(true);
  expect(api.isHostedWebApp).toBe(false);
  expect(native.invoke).toHaveBeenCalledWith('codex_gui_cli_status', {});
  expect(fetcher).not.toHaveBeenCalled();
});

it('does not publish browser preferences through the embedded browser native bridge', async () => {
  const { installCodexUsageCostSync } = await import('../utils/codexUsageCostSync');
  expect(installCodexUsageCostSync()).toBeUndefined();
  expect(native.invoke).not.toHaveBeenCalled();
});

it('keeps independent Web preview separate from the hosted backend', async () => {
  document.head.innerHTML = ''; Reflect.deleteProperty(window, '__TAURI_INTERNALS__');
  const api = await transport();
  expect(api.hasLocalBackend).toBe(false);
  await expect(api.invoke('list_accounts')).rejects.toThrow('unavailable in browser preview');
  expect(native.invoke).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

it('keeps remote session encryption in the hosted page even when an older browser exposes Tauri', async () => {
  const { desktopSessionCrypto, createDesktopKeyPair } = await import('../remoteChat/sessionCipher');
  expect(desktopSessionCrypto).toEqual({});
  const pair = await createDesktopKeyPair();
  expect(pair.secret).toHaveLength(32);
  expect(pair.publicKey).toMatch(/^[a-f0-9]{64}$/);
  expect(native.invoke).not.toHaveBeenCalled();
  pair.secret.fill(0);
});

it('keeps packet compression in the hosted browser when an older container exposes Tauri', async () => {
  const codec = { compress: vi.fn(), decompress: vi.fn(), close: vi.fn() };
  browserCodec.create.mockReturnValue(codec);
  const { createDesktopPacketCompression } = await import('../remoteChat/packetCompression');
  expect(createDesktopPacketCompression()).toBe(codec);
  expect(native.invoke).not.toHaveBeenCalled();
});

it('retains the native packet codec for the installed application', async () => {
  document.head.innerHTML = '';
  native.invoke.mockResolvedValue('AQI=');
  const { createDesktopPacketCompression } = await import('../remoteChat/packetCompression');
  const codec = createDesktopPacketCompression();
  await expect(codec!.compress(Uint8Array.of(1, 2))).resolves.toEqual(Uint8Array.of(1, 2));
  expect(native.invoke).toHaveBeenCalledWith('remote_chat_packet_codec', {
    request: { action: 'compress', data: 'AQI=' },
  });
  expect(browserCodec.create).not.toHaveBeenCalled();
  codec!.close();
});
