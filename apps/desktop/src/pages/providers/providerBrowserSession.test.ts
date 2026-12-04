import { expect, it, vi } from 'vitest';
import { moveNativeBrowserTab, nativeBrowserSession } from '../../../../../shared/browser/managed/providerBrowserSession';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
const request = { url: 'https://example.test', headers: {}, headerOrigin: '', visible: true, navigate: true,
  bounds: { x: 0, y: 0, width: 800, height: 600 } };

it('coalesces resizes and waits for native creation before closing the tab', async () => {
  let finish!: () => void;
  invoke.mockReset().mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
    .mockResolvedValue(undefined);
  const session = nativeBrowserSession('tab', vi.fn());
  session.update(request);
  session.update({ ...request, bounds: { ...request.bounds, width: 900 } });
  const closing = session.close();
  expect(invoke).toHaveBeenCalledTimes(1);
  finish(); await closing;
  expect(invoke.mock.calls.map(([name]) => name)).toEqual(['provider_browser_sync', 'provider_browser_close']);
});

it('does not navigate again on a resize and exposes native platform errors', async () => {
  invoke.mockReset().mockResolvedValue(undefined);
  const fail = vi.fn();
  const session = nativeBrowserSession('tab', fail);
  session.update(request); await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  session.update({ ...request, bounds: { ...request.bounds, width: 900 } });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
  expect(invoke.mock.calls[1][1].request.navigate).toBe(false);
  invoke.mockRejectedValueOnce('market.browserHeadersUnsupported');
  await Promise.resolve(); session.update({ ...request, url: 'https://other.test' });
  await vi.waitFor(() => expect(fail).toHaveBeenCalledWith('market.browserHeadersUnsupported'));
  await session.close();
});

it('docks after pending placement and ignores the detached window’s late resize', async () => {
  let created!: () => void;
  invoke.mockReset().mockResolvedValue(undefined)
    .mockImplementationOnce(() => new Promise<void>(resolve => { created = resolve; }));
  const id = 'docking';
  const rendered = vi.fn(async () => {});
  const source = nativeBrowserSession(id, vi.fn(), rendered);
  const atSource = { ...request, windowId: 'popup' };
  source.update(atSource);
  const moving = moveNativeBrowserTab(id, null);
  expect(invoke).toHaveBeenCalledTimes(1);
  created(); await moving;
  await vi.waitFor(() => expect(rendered).toHaveBeenCalledTimes(1));
  source.update({ ...atSource, bounds: { ...request.bounds, width: 600 } });
  await vi.waitFor(() => expect(rendered).toHaveBeenCalledTimes(2));
  const releasing = source.close();
  const destination = nativeBrowserSession(id, vi.fn());
  destination.update(request);
  await releasing;
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(3));
  expect(invoke.mock.calls).toEqual([
    ['provider_browser_sync', { request: { ...atSource, id } }],
    ['browser_move_tab', { id, windowId: null }],
    ['provider_browser_sync', { request: { ...request, id, navigate: false } }],
  ]);
  await destination.close();
});

it('keeps accepting source placement when a move fails', async () => {
  invoke.mockReset().mockResolvedValue(undefined);
  const id = 'failed-move';
  const source = nativeBrowserSession(id, vi.fn());
  source.update(request);
  invoke.mockRejectedValueOnce(new Error('window closed'));
  await expect(moveNativeBrowserTab(id, 'popup')).rejects.toThrow('window closed');
  source.update({ ...request, visible: false });
  await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('provider_browser_sync',
    { request: { ...request, id, visible: false, navigate: false } }));
  await source.close();
});
