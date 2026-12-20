import { afterEach, expect, it, vi } from 'vitest';
import { ChatController } from '../../../../shared/remote-chat/client/controller';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { basicChatHandshake } from '../../../../shared/remote-chat/testing/handshake';
import { uiText } from '../../../../shared/localization/uiText';

afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

it.each([false, true])('never displays unscoped chats from an old operator (directory=%s)', async directorySyncV1 => {
  let events!: ConnectionEvents;
  const request = vi.fn(async () => ({ ...basicChatHandshake, directorySyncV1 }));
  const controller = new ChatController(callbacks => {
    events = callbacks;
    return { request: <T>() => request() as Promise<T>,
      start: () => { events.mode('direct'); events.ready(); }, stop: () => events.mode('offline') };
  });
  const target = { deviceId: 'phone-a', name: 'Pixel', platform: 'android', online: true };
  controller.setPhone(target);
  try {
    controller.start();
    const event = { method: 'thread/started', params: { thread: {
      id: 'unrelated', name: 'PC', preview: '', cwd: '', updatedAt: 1,
    } } };
    events.event(event);
    await vi.waitFor(() => expect(controller.snapshot().error).toBe(uiText('client.phoneChat.upgrade')));
    events.event(event);
    await controller.list();
    expect(await controller.searchThreads({ search: 'PC', archived: false })).toEqual({ data: [], nextCursor: null });
    expect(controller.snapshot()).toMatchObject({ threads: [], ready: false, connecting: false });
    expect(() => controller.setPhone({ ...target, deviceId: 'phone-b' })).toThrow();
    expect(request).toHaveBeenCalledOnce();
  } finally { controller.stop(); }
});

it('finishes the original GUI initialization across path changes and retains loaded chat state', async () => {
  let events!: ConnectionEvents;
  let initialize!: (value: unknown) => void;
  const request = vi.fn(async (method: string): Promise<unknown> => {
    if (method === 'connect') return new Promise((resolve) => { initialize = resolve; });
    return { data: [], nextCursor: null };
  });
  const controller = new ChatController((callbacks) => {
    events = callbacks;
    return { request: <T>(method: string) => request(method) as Promise<T>,
      start: () => { events.mode('relay'); events.ready(); }, stop: () => events.mode('offline') };
  });
  controller.start();
  events.mode('direct');
  events.mode('connecting');
  events.mode('relay');
  initialize(basicChatHandshake);
  await vi.waitFor(() => expect(controller.snapshot().ready).toBe(true));
  const before = request.mock.calls.length;
  events.mode('direct');
  expect(controller.snapshot().ready).toBe(true);
  expect(request).toHaveBeenCalledTimes(before);
  expect(request.mock.calls.filter(([method]) => method === 'connect')).toHaveLength(1);
  controller.stop();
});

it('retries GUI synchronization after its request fails during an outage and the same session recovers', async () => {
  vi.useFakeTimers();
  let events!: ConnectionEvents;
  let failInitialization!: (error: Error) => void;
  let attempts = 0;
  const request = vi.fn(async (method: string): Promise<unknown> => {
    if (method === 'connect' && ++attempts === 1) {
      return new Promise((_resolve, reject) => { failInitialization = reject; });
    }
    if (method === 'connect') return basicChatHandshake;
    return { data: [], nextCursor: null };
  });
  const controller = new ChatController(callbacks => {
    events = callbacks;
    return { request: <T>(method: string) => request(method) as Promise<T>,
      start: () => { events.mode('relay'); events.ready(); }, stop: () => events.mode('offline') };
  });
  try {
    controller.start();
    events.mode('connecting');
    failInitialization(new Error('Timed out during network outage'));
    await vi.advanceTimersByTimeAsync(0);
    expect(controller.snapshot().ready).toBe(false);
    // Transport v2 resumes without firing ready a second time.
    events.mode('relay');
    events.mode('direct');
    await vi.advanceTimersByTimeAsync(3000);
    expect(request.mock.calls.filter(([method]) => method === 'connect')).toHaveLength(2);
    expect(controller.snapshot().ready).toBe(true);
    expect(controller.snapshot().error).toBe('');
  } finally { controller.stop(); }
});
