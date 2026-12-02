// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { HostedWebApiKeyRequest } from '../../../../shared/platform/localBackend';

const storageKey = 'codex-switch:hosted-web-api-key';
const endpoint = '/__codex_switch__/streams';
const fetcher = vi.fn();
const ok = () => new Response('{}');
const unauthorized = () => new Response('', { status: 401 });

async function openTab(key: string | null) {
  vi.resetModules();
  const api = await import('../../../../shared/platform/localBackend');
  const prompt = vi.fn((request: HostedWebApiKeyRequest) => request.resolve(key));
  api.subscribeToHostedWebApiKeyRequests(prompt);
  return { ...api, prompt };
}

function deferredResponse() {
  let resolve!: (response: Response) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Response>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  vi.stubGlobal('fetch', fetcher);
});

afterEach(() => { vi.unstubAllGlobals(); document.head.innerHTML = ''; });

it('keeps a successful second tab key when the first tab candidate receives a delayed 401', async () => {
  const first = await openTab('wrong-key');
  const second = await openTab('current-key');
  const delayed = deferredResponse();
  fetcher.mockImplementation(async (_path, init) => {
    const key = init.headers['X-API-Key'];
    if (key === 'wrong-key') return delayed.promise;
    return key === 'current-key' ? ok() : unauthorized();
  });
  const pending = first.hostedFetch(endpoint);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(localStorage.getItem(storageKey)).toBeNull();
  expect((await second.hostedFetch(endpoint)).ok).toBe(true);
  expect(localStorage.getItem(storageKey)).toBe('current-key');
  delayed.resolve(unauthorized());
  expect((await pending).status).toBe(401);
  expect(localStorage.getItem(storageKey)).toBe('current-key');
  expect((await first.hostedFetch(endpoint)).ok).toBe(true);
  expect((await second.hostedFetch(endpoint)).ok).toBe(true);
  expect(first.prompt).toHaveBeenCalledOnce();
  expect(second.prompt).toHaveBeenCalledOnce();
});

it.each([false, true])('tracks the rejected retry key when storage changes again: %s', async changed => {
  localStorage.setItem(storageKey, 'old-key');
  const first = await openTab(null);
  const second = await openTab('current-key');
  const initial = deferredResponse();
  const retry = deferredResponse();
  fetcher.mockImplementation(async (_path, init) => {
    const key = init.headers['X-API-Key'];
    if (key === 'old-key') return initial.promise;
    if (key === 'retry-key') return retry.promise;
    return key === 'current-key' ? ok() : unauthorized();
  });
  const pending = first.hostedFetch(endpoint);
  localStorage.setItem(storageKey, 'retry-key');
  initial.resolve(unauthorized());
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  if (changed) {
    localStorage.removeItem(storageKey);
    expect((await second.hostedFetch(endpoint)).ok).toBe(true);
  }
  retry.resolve(unauthorized());
  expect((await pending).status).toBe(401);
  expect(localStorage.getItem(storageKey)).toBe(changed ? 'current-key' : null);
});

it('reuses a second tab verified key after a delayed initial rejection without prompting', async () => {
  const first = await openTab(null);
  const second = await openTab('current-key');
  const delayed = deferredResponse();
  fetcher.mockImplementation(async (_path, init) => init.headers['X-API-Key'] === 'current-key'
    ? ok() : unauthorized()).mockImplementationOnce(() => delayed.promise);
  const pending = first.hostedFetch(endpoint);
  expect((await second.hostedFetch(endpoint)).ok).toBe(true);
  delayed.resolve(unauthorized());
  expect((await pending).ok).toBe(true);
  expect(localStorage.getItem(storageKey)).toBe('current-key');
  expect(first.prompt).not.toHaveBeenCalled();
});

it.each(['success', 'server error', 'network error', 'abort'])(
  'does not persist a candidate before validation completes: %s', async outcome => {
    const tab = await openTab('candidate-key');
    const delayed = deferredResponse();
    fetcher.mockResolvedValueOnce(unauthorized()).mockImplementationOnce(() => delayed.promise);
    const pending = tab.hostedFetch(endpoint);
    const result = pending.catch((error: unknown) => error);
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(localStorage.getItem(storageKey)).toBeNull();
    if (outcome === 'network error') delayed.reject(new TypeError('offline'));
    else if (outcome === 'abort') delayed.reject(new DOMException('Aborted', 'AbortError'));
    else delayed.resolve(outcome === 'success' ? ok() : new Response('', { status: 503 }));
    const response = await result;
    if (outcome === 'network error') expect(response).toMatchObject({ message: 'offline' });
    else if (outcome === 'abort') expect(response).toMatchObject({ name: 'AbortError' });
    else expect(response).toHaveProperty('status', outcome === 'success' ? 200 : 503);
    expect(localStorage.getItem(storageKey)).toBe(outcome === 'success' ? 'candidate-key' : null);
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);
