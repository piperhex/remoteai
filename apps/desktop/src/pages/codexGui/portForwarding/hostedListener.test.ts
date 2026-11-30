import { beforeEach, expect, it, vi } from 'vitest';
import { hostedListenerRequest, openHostedListenerUrl } from './hostedListener';

const mock = vi.hoisted(() => ({ open: vi.fn(), request: vi.fn(), close: vi.fn() }));
vi.mock('../../../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: mock.open }));
beforeEach(() => {
  vi.clearAllMocks(); mock.request.mockResolvedValue({ type: 'done' }); mock.close.mockResolvedValue(undefined);
  mock.open.mockResolvedValue({ result: { type: 'listener', id: 'owned', port: 9000 },
    request: mock.request, close: mock.close });
});

it('only sends mapping operations and client browser links through the owned listener channel', async () => {
  await hostedListenerRequest({ type: 'listen', port: 9000 });
  await openHostedListenerUrl('https://127.0.0.1:9000/path?q=1');
  expect(mock.request).toHaveBeenCalledWith('hosted_mapping_open_link', { url: 'https://127.0.0.1:9000/path?q=1' });
  await expect(openHostedListenerUrl('https://target.test:9000')).rejects.toThrow('PATH_UNAVAILABLE');
  await expect(openHostedListenerUrl('http://127.0.0.1:9001')).rejects.toThrow('PATH_UNAVAILABLE');
  await expect(hostedListenerRequest({ type: 'accept', scope: 'someone-else' })).rejects.toThrow();
  await hostedListenerRequest({ type: 'stop', scope: 'owned' });
  expect(mock.close).toHaveBeenCalledOnce();
  await expect(hostedListenerRequest({ type: 'accept', scope: 'owned' })).rejects.toThrow();
});

it('rejects an opening stream that closes before its listener result arrives', async () => {
  mock.open.mockImplementation(async options => {
    options.onState('closed');
    return { result: { type: 'listener', id: 'early', port: 9000 }, request: mock.request, close: mock.close };
  });
  await expect(hostedListenerRequest({ type: 'listen' })).rejects.toThrow('PATH_UNAVAILABLE');
  expect(mock.close).toHaveBeenCalledOnce();
  await expect(hostedListenerRequest({ type: 'accept', scope: 'early' })).rejects.toThrow();
});

it('removes the listener capability when polling reports lease expiry', async () => {
  await hostedListenerRequest({ type: 'listen', port: 9000 });
  mock.open.mock.calls[0][0].onState('closed');
  await expect(openHostedListenerUrl('http://127.0.0.1:9000')).rejects.toThrow('PATH_UNAVAILABLE');
  expect(mock.request).not.toHaveBeenCalled();
});
