import { afterEach, expect, it, vi } from 'vitest';
import { MultipathChannel } from '../../../../shared/remote-chat/multipathChannel';
import type { Channel } from '../../../../shared/remote-chat/protocol';

afterEach(() => vi.useRealTimers());

function path() {
  let receiver: (text: string) => void = () => undefined;
  let alive = true;
  const send = vi.fn((text: string) => {
    const [kind, sequence] = JSON.parse(text) as [string, number];
    if (alive && kind === 'ping') receiver(JSON.stringify(['pong', sequence]));
  });
  return { silence: () => { alive = false; }, send, channel: {
    readyState: 'open', bufferedAmount: 0, send, close: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(),
    onMessage: (callback: (text: string) => void) => { receiver = callback; },
  } satisfies Channel };
}

it('switches from EasyTier to WebRTC on an initial tie and back when WebRTC stops responding', () => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const disconnected = vi.fn(), opened = vi.fn(), channel = new MultipathChannel({ disconnected });
  const mesh = path(), rtc = path();
  channel.onOpen(opened);
  channel.add(mesh.channel, 1, 'mesh');
  channel.send('mesh data');
  expect(mesh.send).toHaveBeenLastCalledWith(JSON.stringify(['data', 'mesh data']));
  channel.add(rtc.channel, 0, 'rtc');
  channel.send('rtc data');
  expect(rtc.send).toHaveBeenLastCalledWith(JSON.stringify(['data', 'rtc data']));
  rtc.silence(); vi.advanceTimersByTime(3100);
  channel.send('recovered');
  expect(mesh.send).toHaveBeenLastCalledWith(JSON.stringify(['data', 'recovered']));
  expect(disconnected).not.toHaveBeenCalled();
  channel.close();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([[false, 3000], [true, 6000]] as const)('allows a full recovery window for desktop=%s', (desktop, ms) => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const channel = new MultipathChannel({ disconnected: vi.fn() });
  const mesh = path(), rtc = path();
  channel.add(rtc.channel, 0, 'rtc');
  channel.add(mesh.channel, 1, 'mesh');
  vi.advanceTimersByTime(ms - 1);
  channel.tryAlternative(desktop);
  expect(channel.directTransport).toBe('rtc');
  vi.advanceTimersByTime(1);
  channel.tryAlternative(desktop);
  expect(channel.directTransport).toBe('mesh');
  vi.advanceTimersByTime(ms - 1);
  channel.tryAlternative(desktop);
  expect(channel.directTransport).toBe('mesh');
  vi.advanceTimersByTime(1);
  channel.tryAlternative(desktop);
  expect(channel.directTransport).toBe('rtc');
  mesh.silence();
  vi.advanceTimersByTime(ms);
  channel.tryAlternative(desktop);
  expect(channel.directTransport).toBe('rtc');
  expect(mesh.channel.close).not.toHaveBeenCalled();
  expect(rtc.channel.close).not.toHaveBeenCalled();
  channel.close();
});

it('exposes native RTC submission only for the selected path and preserves wrapper depth', () => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const channel = new MultipathChannel({ disconnected: vi.fn() });
  const mesh = path(), rtc = path(), target = { peer: 'peer', channel: 'channel', envelopes: 0 };
  channel.add(mesh.channel, 1, 'mesh');
  expect(channel.nativeChatTarget).toBeUndefined();
  channel.add({ ...rtc.channel, nativeChatTarget: target }, 0, 'rtc');
  expect(channel.nativeChatTarget).toEqual({ ...target, envelopes: 1 });
  rtc.silence(); vi.advanceTimersByTime(3100);
  expect(channel.nativeChatTarget).toBeUndefined();
  channel.close();
});
