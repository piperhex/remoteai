import { afterEach, expect, it, vi } from 'vitest';
import { ConnectionAttempts } from '../../../../shared/remote-chat/connectionAttempts';
import { ConnectionEndpointMonitor } from '../../../../shared/remote-chat/connectionEndpoints';
import { MultipathChannel } from '../../../../shared/remote-chat/multipathChannel';
import type { Channel } from '../../../../shared/remote-chat/protocol';

afterEach(() => vi.useRealTimers());

function timedPath(latency: number, port = 10001) {
  let receive = (_text: string) => {};
  let muted = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const send = vi.fn((text: string) => {
    const [kind, sequence] = JSON.parse(text) as [string, number];
    if (kind !== 'ping' || muted) return;
    const timer = setTimeout(() => { timers.delete(timer); receive(JSON.stringify(['pong', sequence])); }, latency);
    timers.add(timer);
  });
  const channel: Channel = { readyState: 'open', bufferedAmount: 0, send,
    connectionEndpoints: {
      local: { host: '192.168.1.2', port, protocol: 'udp' },
      remote: { host: '192.168.1.3', port: port + 10000, protocol: 'udp' },
    },
    onMessage: callback => { receive = callback; }, onOpen: vi.fn(), onClose: vi.fn(),
    close: () => timers.forEach(timer => clearTimeout(timer)) };
  return { channel, send, setLatency: (next: number) => { latency = next; },
    mute: (value: boolean) => { muted = value; } };
}

function directSession(rtcDelay: number, meshDelay: number) {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const rtc = timedPath(rtcDelay), mesh = timedPath(meshDelay, 10002);
  const disconnected = vi.fn(), diagnostic = vi.fn();
  const channel = new MultipathChannel({ disconnected, diagnostic });
  const attempts = new ConnectionAttempts();
  channel.onOpen(() => attempts.mode('direct', channel.connectionEndpoints, channel.directTransport));
  channel.add(rtc.channel, 0, 'rtc');
  vi.advanceTimersByTime(rtcDelay + 1);
  channel.add(mesh.channel, 1, 'mesh');
  const monitor = new ConnectionEndpointMonitor(() => channel.connectionEndpoints,
    value => attempts.directEndpoints(value, channel.directTransport));
  const selected = () => diagnostic.mock.calls.map(([, fields]) => fields.transport);
  function close() {
    monitor.close();
    channel.close();
    expect(vi.getTimerCount()).toBe(0);
  }
  return { rtc, mesh, channel, disconnected, attempts, selected, close };
}

it('keeps the same LAN sockets through isolated spikes without hiding address events', () => {
  const { rtc, channel, attempts, disconnected, selected, close } = directSession(5, 12);
  vi.advanceTimersByTime(9000);
  for (const spike of [140, 700]) {
    rtc.setLatency(spike);
    vi.advanceTimersByTime(1000);
    rtc.setLatency(5);
    vi.advanceTimersByTime(21000);
  }
  expect(selected()).toEqual(['rtc']);
  expect(attempts.snapshot().map(entry => entry.kind)).toEqual(['connected']);
  expect(channel.connectionEndpoints).toBe(rtc.channel.connectionEndpoints);
  expect(disconnected).not.toHaveBeenCalled();
  close();
});

it.each([[28, 3], [50, 30], [200, 160]])(
  'keeps a healthy %i ms route when the alternative takes %i ms', (active, other) => {
    const { selected, close } = directSession(active, other);
    vi.advanceTimersByTime(20000);
    expect(selected()).toEqual(['rtc']);
    close();
  },
);

it('requires a sustained advantage in both directions, including a return to the preferred route', () => {
  const { rtc, mesh, selected, attempts, disconnected, close } = directSession(100, 8);
  vi.advanceTimersByTime(6000);
  expect(selected()).toEqual(['rtc', 'mesh']);
  expect(attempts.directTransport()).toBe('mesh');
  rtc.setLatency(4);
  vi.advanceTimersByTime(24000);
  expect(selected()).toEqual(['rtc', 'mesh']);
  mesh.setLatency(95);
  vi.advanceTimersByTime(2000);
  expect(selected()).toEqual(['rtc', 'mesh']);
  vi.advanceTimersByTime(2000);
  expect(selected()).toEqual(['rtc', 'mesh', 'rtc']);
  expect(attempts.directTransport()).toBe('rtc');
  expect(attempts.snapshot()).toMatchObject([
    { kind: 'switched', transport: 'rtc' },
    { kind: 'switched', transport: 'mesh' },
    { kind: 'connected', transport: 'rtc' },
  ]);
  expect(disconnected).not.toHaveBeenCalled();
  close();
});

it('starts a new run of successful probes after the alternative misses one', () => {
  const { rtc, mesh, selected, close } = directSession(6, 10);
  vi.advanceTimersByTime(6000);
  rtc.setLatency(120);
  vi.advanceTimersByTime(2000);
  mesh.mute(true);
  vi.advanceTimersByTime(1000);
  mesh.mute(false);
  vi.advanceTimersByTime(2500);
  expect(selected()).toEqual(['rtc']);
  vi.advanceTimersByTime(1000);
  expect(selected()).toEqual(['rtc', 'mesh']);
  close();
});

it.each([2500, 3500])('rejects out-of-order or expired replies delayed by %i ms', delay => {
  const { rtc, mesh, channel, disconnected, close } = directSession(5, 10);
  mesh.mute(true);
  rtc.setLatency(delay);
  vi.advanceTimersByTime(1000); // First slow probe starts at 1 s.
  if (delay < 3000) {
    rtc.setLatency(5);
    vi.advanceTimersByTime(1000); // Its successor completes at 2.005 s.
  }
  rtc.mute(true);
  vi.advanceTimersByTime(4000);
  expect(channel.readyState).toBe('connecting');
  expect(disconnected).toHaveBeenCalledOnce();
  close();
});

it('fails over inside the hold interval and stays on a healthy backup after recovery', () => {
  const { rtc, mesh, channel, selected, disconnected, close } = directSession(4, 10);
  vi.advanceTimersByTime(1000);
  rtc.mute(true);
  vi.advanceTimersByTime(3900);
  expect(channel.connectionEndpoints).toBe(mesh.channel.connectionEndpoints);
  rtc.mute(false);
  vi.advanceTimersByTime(12000);
  expect(selected()).toEqual(['rtc', 'mesh']);
  expect(disconnected).not.toHaveBeenCalled();
  close();
});

it('selects a consistently faster native route and resists insignificant RTT fluctuations', () => {
  vi.useFakeTimers(); vi.setSystemTime(10_000);
  const rtc = timedPath(150), mesh = timedPath(20);
  const diagnostic = vi.fn(), channel = new MultipathChannel({ disconnected: vi.fn(), diagnostic });
  channel.add(rtc.channel, 0, 'rtc');
  vi.advanceTimersByTime(200);
  channel.add(mesh.channel, 1, 'mesh');
  vi.advanceTimersByTime(4000);
  channel.send('before stable window');
  expect(rtc.send).toHaveBeenLastCalledWith(JSON.stringify(['data', 'before stable window']));
  vi.advanceTimersByTime(1500);
  channel.send('faster route');
  expect(mesh.send).toHaveBeenLastCalledWith(JSON.stringify(['data', 'faster route']));
  const switches = diagnostic.mock.calls.filter(([event]) => event === 'path-selected').length;
  rtc.setLatency(25);
  vi.advanceTimersByTime(8000);
  channel.send('stable route');
  expect(mesh.send).toHaveBeenLastCalledWith(JSON.stringify(['data', 'stable route']));
  expect(diagnostic.mock.calls.filter(([event]) => event === 'path-selected')).toHaveLength(switches);
  channel.close(); expect(vi.getTimerCount()).toBe(0);
});
