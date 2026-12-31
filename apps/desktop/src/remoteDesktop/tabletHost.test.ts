import { expect, it, vi } from 'vitest';
import { RemoteDesktopHostRegistry } from './hostRegistry';
import { TabletController } from './tabletController';
import { TABLET_RECEIVER } from '../../../../shared/remote-desktop/tablet';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';

const mode = { width: 3200, height: 2136, fps: 144 };
const pc = { action: 'connect', policy: 'auto', deviceId: 'pad', mode };
const stream = { id: 'lease', offer: { version: 1, token: 'private' } };
const inspect = { action: 'inspect', deviceId: 'pad' };
const overview = { action: 'overview' };

it('allows desktop browser control only over a live same-account session', async () => {
  const call = vi.fn(async (_request: unknown, validUntil: () => number) => validUntil);
  const host = new RemoteDesktopHostRegistry(vi.fn());
  const request = { action: 'tabletV1', request: inspect };
  const future = Date.now() + 60_000;
  host.register('legacy', [], future);
  host.register('guest', [], future);
  host.register('expired', [], Date.now() - 1, call);
  host.register('guest', [], future, call);
  for (const owner of ['legacy', 'guest', 'expired']) {
    await expect(host.request(request, owner)).rejects.toThrow('denied');
  }
  expect(call).not.toHaveBeenCalled();
  host.register('authorized', [], future, call);
  const validUntil = await host.request(request, 'authorized') as () => number;
  expect(call).toHaveBeenCalledWith(inspect, validUntil);
  expect(validUntil()).toBe(future);
  host.register('authorized', [], future + 60_000);
  expect(validUntil()).toBe(future + 60_000);
  host.release('authorized');
  host.register('authorized', [], future, call);
  expect(validUntil()).toBe(0);
});

function setup(feedback: { canRefresh?: boolean; hz?: number; route?: 'usb' | 'lan' } = {}, tools = false) {
  const stop = vi.fn();
  const until = Date.now() + 120_000;
  const answer = vi.fn(async (body: Record<string, unknown>) => {
    if (body.action === 'inspect') return { model: 'Actual model', modes: [mode] };
    if (tools && body.action === 'display') return { id: stream.id, toolsVisible: true };
    if (tools && body.action === 'tools') return { id: stream.id, toolsVisible: body.visible };
    return { id: stream.id };
  });
  const media = vi.fn(async (body: object) => {
    if ((body as { action: string }).action === 'start') return stream;
    return { state: 'connected', route: 'usb', mode, ...feedback };
  });
  let receiver!: ConnectionEvents;
  const channel = { start: () => receiver.ready(), stop, authenticatedUntil: until,
    request: <T>(_method: string, body?: unknown) => answer(body as Record<string, unknown>) as Promise<T> };
  const connect = vi.fn((_identity, _id, events: ConnectionEvents) => { receiver = events; return channel; });
  const controller = new TabletController({
    directory: async () => ({ identity: { baseUrl: 'https://account.test', userId: 'user' },
      currentDeviceId: 'pc', devices: [], phones: [
        { deviceId: 'pad', platform: 'android', name: 'Pad', online: true },
        { deviceId: 'offline', platform: 'android', name: 'Other', online: false },
      ] }),
    media: <T>(request: object) => media(request) as Promise<T>,
    connect,
  });
  controller.setAccount({ baseUrl: 'https://account.test', userId: 'user' });
  return { controller, stop, connect, until, media, answer, channel,
    close: (id: string, error?: string) => receiver.event({ method: TABLET_RECEIVER, id, error }) };
}

it('keeps the Mac permission error when the tablet reports it before the next host poll', async () => {
  const { controller, close, stop } = setup();
  await controller.request(pc);
  const error = 'client.tabletDisplay.macPermissions';
  close(stream.id, error);
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(await controller.request(overview)).toEqual({ state: 'ended', error });
});

it('probes only a listed tablet and never activates a display during discovery', async () => {
  const { controller, stop, connect, media } = setup();
  for (const deviceId of ['offline', 'unlisted', 'pc']) {
    await expect(controller.request({ ...inspect, deviceId })).rejects.toThrow('noTablet');
  }
  await expect(controller.request({ action: 'start', policy: 'lan', model: 'Pad' })).rejects.toThrow('invalid');
  await expect(controller.request({ ...pc, policy: 'cloud' })).rejects.toThrow('invalid');
  await expect(controller.request(pc, Date.now)).rejects.toThrow('denied');
  expect(connect).not.toHaveBeenCalled();
  await expect(controller.request(inspect)).resolves.toEqual({ model: 'Actual model', modes: [mode] });
  expect(stop).toHaveBeenCalledOnce();
  expect(media).not.toHaveBeenCalled();
});

it('changes only the connected receiver controls, preserves its setting across polls and resets on a new lease',
  async () => {
    vi.useFakeTimers();
    const { controller, answer, channel, media } = setup({}, true);
    const hide = { action: 'tools', deviceId: 'pad', visible: false };
    try {
      await expect(controller.request(hide)).rejects.toThrow('ended');
      await expect(controller.request(pc)).resolves.toMatchObject({ toolsVisible: true });
      await expect(controller.request({ ...hide, deviceId: 'other' })).rejects.toThrow('ended');
      await expect(controller.request({ ...hide, visible: 'false' })).rejects.toThrow('invalid');
      await expect(controller.request(hide, Date.now)).rejects.toThrow('denied');
      expect(answer).toHaveBeenCalledTimes(2);
      const changing = controller.request(hide);
      await expect(controller.request(hide)).rejects.toThrow('notReady');
      await expect(changing).resolves.toMatchObject({ state: 'connected', toolsVisible: false });
      expect(answer).toHaveBeenLastCalledWith({ ...hide, operation: TABLET_RECEIVER, id: stream.id });
      await vi.advanceTimersByTimeAsync(1500);
      expect(await controller.request(overview)).toMatchObject({ toolsVisible: false });
      expect(media).toHaveBeenCalledTimes(3);
      await controller.finish();
      await expect(controller.request(pc)).resolves.toMatchObject({ toolsVisible: true });
      channel.authenticatedUntil = 0;
      await expect(controller.request(hide)).rejects.toThrow('denied');
    } finally { await controller.finish(); vi.useRealTimers(); }
  });

it('does not send unsupported controls or accept an acknowledgement for another stream', async () => {
  const hide = { action: 'tools', deviceId: 'pad', visible: false };
  const old = setup();
  await old.controller.request(pc);
  await expect(old.controller.request(hide)).rejects.toThrow('notReady');
  expect(old.answer).toHaveBeenCalledTimes(2);
  await old.controller.finish();
  const { controller, answer } = setup({}, true);
  await controller.request(pc);
  answer.mockResolvedValueOnce({ id: 'other', toolsVisible: false });
  await expect(controller.request(hide)).rejects.toThrow('notReady');
  expect(await controller.request(overview)).toMatchObject({ toolsVisible: true, state: 'connected' });
  await controller.finish();
});

it('has the PC choose the route and timing, and never discloses the offer to management clients', async () => {
  const { controller, answer, close, media, stop, until } = setup();
  const status = await controller.request({ ...pc, expiresAt: 5, model: 'wrong', address: 'invalid' });
  expect(status).toEqual({ deviceId: 'pad', name: 'Pad', mode, policy: 'auto', state: 'connected', route: 'usb' });
  expect(media).toHaveBeenNthCalledWith(1, { action: 'start', model: 'Actual model', mode, policy: 'auto',
    expiresAt: until });
  expect(answer).toHaveBeenNthCalledWith(2, { operation: TABLET_RECEIVER, deviceId: 'pad',
    action: 'display', stream, mode });
  await expect(controller.request(pc)).rejects.toThrow('busy');
  await expect(controller.request({ action: 'disconnect', deviceId: 'nothing' })).rejects.toThrow('ended');
  close('stale');
  expect(stop).not.toHaveBeenCalled();
  close(stream.id);
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(media).toHaveBeenLastCalledWith({ action: 'end', id: stream.id });
  expect(await controller.request(overview)).toMatchObject({ state: 'ended' });
});

it('only requests a temporary refresh change on the active eligible tablet', async () => {
  const request = { action: 'refresh', deviceId: 'pad', hz: 500, serial: 'other' };
  const { controller, channel, media } = setup({ canRefresh: true, hz: 60 });
  await expect(controller.request(request)).rejects.toThrow('ended');
  await controller.request(pc);
  await expect(controller.request({ ...request, deviceId: 'other' })).rejects.toThrow('ended');
  await controller.request(request);
  expect(media).toHaveBeenLastCalledWith({ action: 'refresh', id: 'lease' });
  channel.authenticatedUntil = 0;
  await expect(controller.request(request)).rejects.toThrow('denied');
  await controller.finish();
  for (const feedback of [{}, { canRefresh: true, route: 'lan' as const }]) {
    const test = setup(feedback);
    await test.controller.request(pc);
    await expect(test.controller.request(request)).rejects.toThrow('refreshFailed');
    expect(test.media).not.toHaveBeenCalledWith({ action: 'refresh', id: 'lease' });
    await test.controller.finish();
  }
});

it('requires an unexpired grant and rechecks the selected mode before creating a lease', async () => {
  const { controller, channel, media } = setup();
  await expect(controller.request({ ...pc, mode: { ...mode, fps: 120 } })).rejects.toThrow('modeError');
  channel.authenticatedUntil = Date.now() - 1;
  await expect(controller.request(pc)).rejects.toThrow('denied');
  expect(media).not.toHaveBeenCalled();
});

it('ends any allocated output when an invitation fails', async () => {
  const { controller, answer, media, stop } = setup();
  answer.mockResolvedValueOnce({ model: 'Pad', modes: [mode] }).mockRejectedValueOnce(new Error('busy'));
  await expect(controller.request(pc)).rejects.toThrow('busy');
  expect(media).toHaveBeenLastCalledWith({ action: 'end', id: 'lease' });
  expect(stop).toHaveBeenCalled();
});

it('revokes live media on account change without disrupting the same account', async () => {
  const { controller, media, stop } = setup();
  await controller.request(pc);
  controller.setAccount({ baseUrl: 'https://account.test', userId: 'user' });
  expect(stop).not.toHaveBeenCalled();
  controller.setAccount({ baseUrl: 'https://account.test', userId: 'other' });
  await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
  expect(media).toHaveBeenLastCalledWith({ action: 'end', id: 'lease' });
  await expect(controller.request(pc)).rejects.toThrow('denied');
  controller.setAccount(null);
  await expect(controller.request(overview)).rejects.toThrow('denied');
});

it('cancels an in-flight startup even after a rapid logout and login to the same account', async () => {
  const { controller, connect } = setup();
  const start = controller.request(pc);
  controller.setAccount(null);
  controller.setAccount({ baseUrl: 'https://account.test', userId: 'user' });
  await expect(start).rejects.toThrow('denied');
  expect(connect).not.toHaveBeenCalled();
});

it('stops an in-flight invitation when the initiating browser loses its grant', async () => {
  const { controller, answer, media } = setup();
  let authorized = true;
  answer.mockResolvedValueOnce({ model: 'Pad', modes: [mode] }).mockImplementationOnce(async () => {
    authorized = false;
    return { id: stream.id };
  });
  await expect(controller.request(pc, () => authorized ? Date.now() + 30_000 : 0)).rejects.toThrow('denied');
  expect(media).toHaveBeenLastCalledWith({ action: 'end', id: 'lease' });
});

it('rechecks management authorization when a tablet eventually accepts', async () => {
  const { controller, channel, answer, media } = setup();
  answer.mockResolvedValueOnce({ model: 'Pad', modes: [mode] }).mockImplementationOnce(async () => {
    channel.authenticatedUntil = Date.now() - 1;
    return { id: stream.id };
  });
  await expect(controller.request(pc)).rejects.toThrow('denied');
  expect(media).toHaveBeenLastCalledWith({ action: 'end', id: 'lease' });
});
