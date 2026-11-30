// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const fetcher = vi.fn();
beforeEach(() => {
  vi.resetModules(); vi.resetAllMocks(); sessionStorage.clear();
  document.head.innerHTML = '<meta name="codex-switch-runtime" content="hosted">';
  vi.stubGlobal('fetch', fetcher);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.head.innerHTML = ''; });
const transport = () => import('../../../../shared/platform/localBackend');
const ok = () => new Response('{}');

it('keeps the key on same-origin API paths and refuses redirects and external credentials', async () => {
  sessionStorage.setItem('codex-switch:hosted-web-api-key', 'lan-key');
  const { hostedFetch } = await transport();
  fetcher.mockResolvedValue(ok());
  await hostedFetch('/__codex_switch__/streams', { method: 'POST', body: '{}',
    headers: { Authorization: 'Bearer external', 'X-API-Key': 'override' }, redirect: 'follow' });
  expect(fetcher).toHaveBeenCalledWith('/__codex_switch__/streams', expect.objectContaining({
    redirect: 'error', credentials: 'same-origin', headers: { 'X-API-Key': 'lan-key' },
  }));
  for (const path of ['https://external.invalid/api', '//external.invalid', '/__codex_switch__/../outside']) {
    await expect(hostedFetch(path)).rejects.toThrow('serving client');
  }
  expect(fetcher).toHaveBeenCalledOnce();
});

it('shares authentication prompts and retains the key when session storage is unavailable', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('disabled'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('disabled'); });
  const { hostedFetch, subscribeToHostedWebApiKeyRequests } = await transport();
  const prompt = vi.fn();
  const stop = subscribeToHostedWebApiKeyRequests(prompt);
  fetcher.mockImplementation(async (_path, init) => init.headers['X-API-Key'] === 'correct' ? ok()
    : new Response('', { status: 401 }));
  const requests = [hostedFetch('/__codex_switch__/streams'), hostedFetch('/__codex_switch__/api/invoke')];
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  prompt.mock.calls[0][0].resolve('correct');
  await Promise.all(requests);
  await hostedFetch('/__codex_switch__/streams');
  expect(prompt).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls.at(-1)?.[1].headers['X-API-Key']).toBe('correct');
  stop();
});

it('cancels a pending authentication wait without retrying a mutation', async () => {
  const { hostedFetch, subscribeToHostedWebApiKeyRequests } = await transport();
  const prompt = vi.fn(); const stop = subscribeToHostedWebApiKeyRequests(prompt);
  fetcher.mockResolvedValue(new Response('', { status: 401 }));
  const controller = new AbortController();
  const pending = hostedFetch('/__codex_switch__/streams', { signal: controller.signal, method: 'POST' });
  const rejected = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(prompt).toHaveBeenCalledOnce());
  controller.abort(); await rejected;
  prompt.mock.calls[0][0].resolve('key');
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledOnce(); stop();
});

it('does not replay a mutation after an uncertain network failure', async () => {
  const { hostedFetch } = await transport();
  fetcher.mockRejectedValue(new TypeError('network failure'));
  await expect(hostedFetch('/__codex_switch__/streams', { method: 'POST' })).rejects.toThrow('network failure');
  expect(fetcher).toHaveBeenCalledOnce();
});
