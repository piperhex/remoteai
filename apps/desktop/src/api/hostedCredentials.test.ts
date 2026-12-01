// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HostedWebApiKeyRequest } from '../../../../shared/platform/localBackend';

const storageKey = 'codex-switch:hosted-web-api-key';
const transport = () => import('../../../../shared/platform/localBackend');
const fetcher = vi.fn();
const ok = () => new Response('{}');

beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks(); localStorage.clear(); sessionStorage.clear();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  vi.stubGlobal('fetch', fetcher);
  fetcher.mockImplementation(async (_path, init) => init.headers['X-API-Key'] === 'current-key'
    ? ok() : new Response('', { status: 401 }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.head.innerHTML = ''; });

it('restores authentication after closing the tab and opening the same origin again', async () => {
  const first = await transport();
  const stop = first.subscribeToHostedWebApiKeyRequests(request => request.resolve('current-key'));
  expect((await first.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  stop();
  expect(localStorage.getItem(storageKey)).toBe('current-key');

  // Closing a tab drops its module state and session storage, but retains origin storage.
  vi.resetModules(); sessionStorage.clear(); fetcher.mockClear();
  const reopened = await transport();
  const prompt = vi.fn((request: HostedWebApiKeyRequest) => request.resolve(null));
  const unsubscribe = reopened.subscribeToHostedWebApiKeyRequests(prompt);
  expect((await reopened.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(prompt).not.toHaveBeenCalled();
  unsubscribe();
});

it('does not restore or migrate an old per-tab credential', async () => {
  sessionStorage.setItem(storageKey, 'current-key');
  const api = await transport();
  const prompt = vi.fn((request: HostedWebApiKeyRequest) => request.resolve(null));
  const stop = api.subscribeToHostedWebApiKeyRequests(prompt);
  expect((await api.hostedFetch('/__codex_switch__/streams')).status).toBe(401);
  expect(prompt).toHaveBeenCalledOnce();
  expect(localStorage.getItem(storageKey)).toBeNull();
  stop();
});

it('prefers the persisted credential to a stale legacy tab credential', async () => {
  localStorage.setItem(storageKey, 'current-key'); sessionStorage.setItem(storageKey, 'old-key');
  const api = await transport();
  expect((await api.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  expect(fetcher).toHaveBeenCalledOnce();
});

it('clears a rejected credential and persists the replacement', async () => {
  localStorage.setItem(storageKey, 'old-key');
  const api = await transport();
  const stop = api.subscribeToHostedWebApiKeyRequests(request => {
    expect(localStorage.getItem(storageKey)).toBeNull();
    request.resolve('current-key');
  });
  expect((await api.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  expect(localStorage.getItem(storageKey)).toBe('current-key');
  stop();
});

it('does not retain a rejected replacement key', async () => {
  const api = await transport();
  const stop = api.subscribeToHostedWebApiKeyRequests(request => request.resolve('wrong-key'));
  expect((await api.hostedFetch('/__codex_switch__/streams')).status).toBe(401);
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect(sessionStorage.getItem(storageKey)).toBeNull();
  stop();
});

it('retains the saved credential after transient network or server failures', async () => {
  localStorage.setItem(storageKey, 'current-key');
  const api = await transport();
  fetcher.mockRejectedValueOnce(new TypeError('offline'));
  await expect(api.hostedFetch('/__codex_switch__/streams')).rejects.toThrow('offline');
  fetcher.mockResolvedValueOnce(new Response('', { status: 503 }));
  expect((await api.hostedFetch('/__codex_switch__/streams')).status).toBe(503);
  expect(localStorage.getItem(storageKey)).toBe('current-key');
});

it('uses a replacement saved by another tab instead of retaining an old in-memory key', async () => {
  const api = await transport();
  const stop = api.subscribeToHostedWebApiKeyRequests(request => request.resolve('current-key'));
  expect((await api.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  stop();
  localStorage.setItem(storageKey, 'replacement-key');
  fetcher.mockResolvedValue(ok());
  await api.hostedFetch('/__codex_switch__/streams');
  expect(fetcher.mock.calls.at(-1)?.[1].headers['X-API-Key']).toBe('replacement-key');
});

it('retains the key in memory for this page when persistent storage is disabled', async () => {
  vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => { throw new Error('disabled'); });
  const api = await transport();
  const stop = api.subscribeToHostedWebApiKeyRequests(request => request.resolve('current-key'));
  expect((await api.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  stop();
  expect((await api.hostedFetch('/__codex_switch__/streams')).ok).toBe(true);
  expect(sessionStorage.getItem(storageKey)).toBeNull();
});
