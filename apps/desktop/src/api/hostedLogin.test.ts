// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { prepareBackendTests } from '../../scripts/testing/prepareBackendTests';

prepareBackendTests();
const native = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: native.invoke }));
const fetchMock = vi.fn();
beforeEach(() => {
  vi.resetModules(); vi.clearAllMocks();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  sessionStorage.clear(); sessionStorage.setItem('codex-switch:hosted-web-api-key', 'fixture-key');
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ ok: true, result: {} })));
});
afterEach(() => { document.head.innerHTML = ''; vi.unstubAllGlobals(); });

it('sends login commands only to the authenticated hosting client', async () => {
  const open = vi.spyOn(window, 'open');
  const { beginLogin, beginWebSessionLogin } = await import('./backend');
  await beginLogin(false, true); await beginWebSessionLogin();
  expect(fetchMock.mock.calls.map(([url, init]) => ({ url, request: JSON.parse(init.body) }))).toEqual([
    { url: '/__codex_switch__/api/invoke', request: {
      command: 'start_login', args: { embedded: false, privateMode: true },
    } },
    { url: '/__codex_switch__/api/invoke', request: { command: 'start_web_session_login', args: {} } },
  ]);
  expect(fetchMock.mock.calls[0][1].headers['X-API-Key']).toBe('fixture-key');
  expect(open).not.toHaveBeenCalled(); expect(native.invoke).not.toHaveBeenCalled();
  open.mockRestore();
});

it('rejects client launch errors instead of falling back to browser authorization', async () => {
  fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: false, error: 'fixture failed' })));
  const { beginWebSessionLogin } = await import('./backend');
  await expect(beginWebSessionLogin()).rejects.toThrow('fixture failed');
});
