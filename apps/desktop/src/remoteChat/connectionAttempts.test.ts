import { expect, it, vi } from 'vitest';
import { ATTEMPTS_PER_PATH, ConnectionAttempts } from '../../../../shared/remote-chat/connectionAttempts';
import { CONNECTION_ERRORS } from '../../../../shared/remote-chat/connectionErrors';
import { signalPublicEndpoints } from '../../../../shared/remote-chat/publicEndpoints';

const remote = { host: '2001:db8::8', port: 42123, protocol: 'udp' } as const;
const local = { host: '192.168.1.7', port: 32123, protocol: 'udp' } as const;

it('coalesces dual latency samples but publishes reconnects and endpoint changes immediately', () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(10_000);
  const log = new ConnectionAttempts();
  const first = { id: 1, state: 'connected', transport: 'rtc', rttMs: 10, endpoints: { local } } as const;
  const second = { id: 2, state: 'connected', transport: 'mesh', rttMs: 20 } as const;
  const listener = vi.fn();
  const stop = log.subscribe(listener);
  try {
    log.setDirectPaths([first, second]);
    const previous = log.directPaths();
    now.mockReturnValue(11_000);
    log.setDirectPaths([first, { ...second, rttMs: 19 }]);
    expect(log.directPaths()).toBe(previous);
    now.mockReturnValue(13_000);
    log.setDirectPaths([first, { ...second, rttMs: 15 }]);
    expect(log.directPaths()[1].rttMs).toBe(15);
    log.setDirectPaths([first, { ...second, endpoints: { remote } }]);
    expect(log.directPaths()[1].endpoints?.remote).toEqual(remote);
    log.setDirectPaths([first, { id: 2, state: 'retry', transport: 'mesh' }]);
    expect(log.directPaths()[1].endpoints).toBeUndefined();
    log.setDirectPaths([]);
    expect(listener).toHaveBeenCalledTimes(5);
    expect(log.snapshot()).toEqual([]);
  } finally { stop(); now.mockRestore(); }
});

it('retains only the socket origin with an explicit port and never records arbitrary failure text', () => {
  const log = new ConnectionAttempts();
  log.openRelay('wss://user:secret@relay.example.test/private/path?token=abc#key');
  log.relayFailed('Authorization: Bearer secret');
  log.openRelay('ws://[2001:db8::1]:8100/device-chat');
  log.relayFailed(CONNECTION_ERRORS.authorization);
  expect(log.snapshot().map(row => [row.kind, row.addresses])).toEqual([
    ['denied', [{ label: 'server', value: 'ws://[2001:db8::1]:8100' }]],
    ['retry', [{ label: 'server', value: 'ws://[2001:db8::1]:8100' }]],
    ['failed', [{ label: 'server', value: 'wss://relay.example.test:443' }]],
    ['opening', [{ label: 'server', value: 'wss://relay.example.test:443' }]],
  ]);
  expect(log.snapshot().every(row => row.transport === 'websocket')).toBe(true);
  expect(JSON.stringify(log.snapshot())).not.toMatch(/user|secret|private|token|key|Bearer/);
});

it('never treats a discovered candidate as the selected address, even on a successful connection', () => {
  const log = new ConnectionAttempts();
  log.beginDirect();
  log.addressAttempt({ kind: 'found', side: 'remote', address: remote });
  log.addressAttempt({ kind: 'found', side: 'remote', address: { ...remote, host: 'hidden.local' } });
  log.available('direct', 7.6, undefined, 'rtc');
  log.mode('direct', undefined, 'rtc');
  expect(log.snapshot()).toMatchObject([
    { kind: 'connected', transport: 'rtc', addresses: [] },
    { kind: 'available', transport: 'rtc', addresses: [], values: { ms: 8 } },
    { kind: 'found', addresses: [{ label: 'remoteCandidate', value: '[2001:db8::8]:42123 · UDP' }] },
    { kind: 'connecting', addresses: [] },
  ]);
});

it('records private and temporary candidates once without publishing them as public or retaining raw SDP', () => {
  const log = new ConnectionAttempts();
  const mdns = 'bc2074ac-c43a-411e-9d74-3dbbd4e3c542.local';
  const sdp = ['a=ice-pwd:secret', 'a=candidate:0 1 UDP 1 192.168.1.7 32123 typ host',
    'a=candidate:1 1 UDP 1 ' + mdns + ' 52311 typ host', 'a=candidate:2 1 UDP 1 invalid.local 40401 typ host',
    'a=candidate:3 1 UDP 1 203.0.113.15 53111 typ relay'].join('\r\n');
  const observe = () => signalPublicEndpoints({ kind: 'sdp', sdp },
    address => log.addressAttempt({ kind: 'found', side: 'remote', address }));
  expect(observe()).toEqual([]);
  observe();
  expect(log.snapshot().map(row => row.addresses[0].value)).toEqual([
    mdns + ':52311 · UDP', '192.168.1.7:32123 · UDP',
  ]);
  expect(JSON.stringify(log.snapshot())).not.toMatch(/secret|invalid|203\.0\.113/);
});

it('keeps confirmed addresses with their event across changes, route switches and reconnects', () => {
  const log = new ConnectionAttempts();
  log.openRelay('wss://example.test');
  log.mode('relay');
  log.mode('direct', { local, remote });
  log.directEndpoints({ local, remote });
  const localPublic = { ...local, host: '203.0.113.77' };
  log.directEndpoints({ local, localPublic, remote });
  log.mode('relay');
  log.directEndpoints({ remote });
  log.beginDirect(true);
  log.direct('timeout');
  const rows = log.snapshot();
  expect(rows.map(row => row.kind)).toEqual([
    'timeout', 'retry', 'switched', 'interrupted', 'changed', 'switched', 'connected', 'opening',
  ]);
  expect(rows[0].addresses).toEqual([]);
  expect(rows[2].addresses).toEqual([{ label: 'server', value: 'wss://example.test:443' }]);
  expect(rows[3].addresses).toEqual(rows[4].addresses);
  expect(rows[3].addresses).toEqual([
    { label: 'local', value: '192.168.1.7:32123 · UDP' },
    { label: 'public', value: '203.0.113.77:32123 · UDP' },
    { label: 'remote', value: '[2001:db8::8]:42123 · UDP' },
  ]);
  expect(rows[5].addresses).toHaveLength(2);
});

it('keeps simultaneous attempts and late replies separate from the selected transport', () => {
  const log = new ConnectionAttempts();
  log.mode('direct', { local }, 'mesh');
  log.beginDirect(true);
  log.addressAttempt({ kind: 'found', side: 'remote', address: remote });
  log.direct('negotiationFailed');
  log.available('direct', 8, { remote }, 'rtc');
  expect(log.directTransport()).toBe('mesh');
  log.mode('relay');
  expect(log.directTransport()).toBeUndefined();
  expect(log.snapshot()).toMatchObject([
    { kind: 'switched', transport: 'websocket' },
    { kind: 'interrupted', transport: 'mesh', addresses: [{ label: 'local', value: '192.168.1.7:32123 · UDP' }] },
    { kind: 'available', transport: 'rtc', addresses: [{ label: 'remote' }] },
    { kind: 'negotiationFailed', transport: 'rtc', addresses: [{ label: 'remoteCandidate' }] },
    { kind: 'found', transport: 'rtc' },
    { kind: 'retry', transport: 'rtc', addresses: [] },
    { kind: 'connected', transport: 'mesh' },
  ]);
});

it('publishes only the selected direct transport even after log eviction or interrupted reconnects', () => {
  const log = new ConnectionAttempts();
  const selected = vi.fn(log.directTransport);
  const unsubscribe = log.subscribe(selected);
  log.mode('direct', undefined, 'rtc');
  expect(selected).toHaveLastReturnedWith('rtc');
  for (let i = 0; i < ATTEMPTS_PER_PATH; i++) log.beginDirect(true, 'mesh');
  expect(selected).toHaveLastReturnedWith('rtc');
  log.directEndpoints(undefined, 'mesh');
  expect(selected).toHaveLastReturnedWith('mesh');
  log.mode('connecting');
  expect(selected).toHaveLastReturnedWith(undefined);
  log.mode('direct');
  expect(selected).toHaveLastReturnedWith(undefined);
  log.directEndpoints({ remote }, 'rtc');
  expect(selected).toHaveLastReturnedWith('rtc');
  log.mode('offline');
  expect(selected).toHaveLastReturnedWith(undefined);
  unsubscribe();
});

it('logs transport switches once even when the addresses are identical or missing', () => {
  const log = new ConnectionAttempts();
  log.mode('direct', { remote }, 'rtc');
  log.directEndpoints({ remote }, 'mesh');
  log.directEndpoints({ remote }, 'mesh');
  log.directEndpoints(undefined, 'rtc');
  log.directEndpoints({ local });
  log.mode('offline');
  log.directEndpoints({ remote }, 'mesh');
  expect(log.snapshot()).toMatchObject([
    { kind: 'interrupted', transport: 'rtc', addresses: [{ label: 'local' }] },
    { kind: 'changed', transport: 'rtc', addresses: [{ label: 'local' }] },
    { kind: 'switched', transport: 'rtc', addresses: [] },
    { kind: 'switched', transport: 'mesh', addresses: [{ label: 'remote' }] },
    { kind: 'connected', transport: 'rtc', addresses: [{ label: 'remote' }] },
  ]);
});

it('keeps stable snapshots and bounds the two paths independently when the view is closed', () => {
  const log = new ConnectionAttempts();
  const listener = vi.fn();
  const unsubscribe = log.subscribe(listener);
  const stopThrowing = log.subscribe(() => { throw new Error('View unavailable'); });
  log.openRelay('ws://example.test');
  const previous = log.snapshot();
  expect(log.snapshot()).toBe(previous);
  unsubscribe();
  stopThrowing();
  for (let i = 0; i < ATTEMPTS_PER_PATH + 2; i++) log.beginDirect(true);
  expect(log.snapshot()).toHaveLength(ATTEMPTS_PER_PATH + 1);
  expect(log.snapshot().at(-1)).toBe(previous[0]);
  for (let i = 0; i < ATTEMPTS_PER_PATH + 2; i++) log.relay('retry');
  expect(log.snapshot()).toHaveLength(2 * ATTEMPTS_PER_PATH);
  expect(log.snapshot().at(-1)?.id).toBe(4);
  expect(previous).toHaveLength(1);
  expect(listener).toHaveBeenCalledOnce();
});
