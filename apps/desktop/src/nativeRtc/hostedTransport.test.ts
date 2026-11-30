import { beforeEach, expect, it, vi } from 'vitest';
import { HostedRtcTransport } from './hostedTransport';
import type { HostedChannel } from '../../../../shared/platform/hostedChannel';
import { HostedRtcEvents } from './hostedEvents';
import type { NativeRtcEvent } from './types';

const mocks = vi.hoisted(() => ({ open: vi.fn(), request: vi.fn(), close: vi.fn() }));
vi.mock('../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: mocks.open }));
beforeEach(() => {
  vi.clearAllMocks(); mocks.close.mockResolvedValue(undefined);
  mocks.open.mockResolvedValue({ result: 'host-peer', request: mocks.request, close: mocks.close });
});

it('uses the owning channel for native RTC and binary packets without opening browser sockets', async () => {
  const transport = new HostedRtcTransport(vi.fn());
  expect(await transport.invoke('native_rtc_open', { configuration: {} })).toBe('host-peer');
  mocks.request.mockResolvedValue(btoa('\0\xff'));
  expect(new Uint8Array(await transport.invoke<ArrayBuffer>('native_rtc_receive'))).toEqual(Uint8Array.of(0, 255));
  await transport.send('control', Uint8Array.of(0, 255), false);
  expect(mocks.request).toHaveBeenLastCalledWith('native_rtc_send', { key: 'control', data: [0, 255], text: false });
  await transport.invoke('native_rtc_close'); expect(mocks.close).toHaveBeenCalledOnce();
  await expect(transport.invoke('native_rtc_poll')).rejects.toThrow();
});

it('does not retry failed mutations', async () => {
  const transport = new HostedRtcTransport(vi.fn());
  await transport.invoke('native_rtc_open', { configuration: {} });
  mocks.request.mockRejectedValue(new Error('lost response'));
  await expect(transport.invoke('native_rtc_operation', { request: { operation: { kind: 'offer' } } }))
    .rejects.toThrow('lost response');
  expect(mocks.request).toHaveBeenCalledOnce(); await transport.invoke('native_rtc_close');
});

it('releases a peer that finishes opening after its view closes', async () => {
  let opened!: (channel: HostedChannel<string>) => void;
  mocks.open.mockReturnValue(new Promise<HostedChannel<string>>(resolve => { opened = resolve; }));
  const transport = new HostedRtcTransport(vi.fn());
  const opening = transport.invoke('native_rtc_open', { configuration: {} });
  const closing = transport.invoke('native_rtc_close');
  opened({ result: 'late-peer', request: mocks.request, close: mocks.close });
  await Promise.all([opening, closing]);
  expect(mocks.close).toHaveBeenCalled();
  await expect(transport.invoke('native_rtc_poll')).rejects.toThrow('PATH_UNAVAILABLE');
  expect(mocks.request).not.toHaveBeenCalled();
});

it('receives RTC events through the shared stream without issuing an HTTP poll per peer', async () => {
  const transport = new HostedRtcTransport(vi.fn());
  await transport.invoke('native_rtc_open', { configuration: {} });
  const options = mocks.open.mock.calls[0][0] as { args: { eventStream: boolean };
    onEvent: (events: NativeRtcEvent[]) => void };
  expect(options.args.eventStream).toBe(true);
  options.onEvent([{ kind: 'state', state: 'connecting' }]);
  expect(await transport.invoke('native_rtc_poll')).toEqual([{ kind: 'state', state: 'connecting' }]);
  const waiting = transport.invoke('native_rtc_poll');
  await transport.invoke('native_rtc_close');
  expect(await waiting).toEqual([{ kind: 'closed' }]);
  expect(mocks.request).not.toHaveBeenCalled();
});

it('bounds pushed events and closes the owning peer when its consumer cannot keep up', async () => {
  const failed = vi.fn();
  const transport = new HostedRtcTransport(failed);
  await transport.invoke('native_rtc_open');
  const options = mocks.open.mock.calls[0][0] as { onEvent: (events: NativeRtcEvent[]) => void };
  options.onEvent(Array.from({ length: 128 }, () => ({ kind: 'binaryReady' })));
  options.onEvent([{ kind: 'binaryReady' }]);
  await vi.waitFor(() => expect(mocks.close).toHaveBeenCalledOnce());
  expect(failed).toHaveBeenCalledOnce();
  await expect(transport.invoke('native_rtc_poll')).rejects.toThrow('PATH_UNAVAILABLE');
});

it('limits RTC event bytes and keeps a single local reader without dropping queued state', async () => {
  const events = new HostedRtcEvents();
  expect(() => events.push([{ kind: 'text', key: 'data', text: 'a'.repeat(2 * 1024 * 1024) }])).toThrow();
  const reading = events.poll();
  await expect(events.poll()).rejects.toThrow('PATH_UNAVAILABLE');
  events.push([{ kind: 'state', state: 'connected' }]);
  expect(await reading).toEqual([{ kind: 'state', state: 'connected' }]);
  events.close();
  events.push([{ kind: 'state', state: 'failed' }]);
  expect(await events.poll()).toEqual([{ kind: 'closed' }]);
});
