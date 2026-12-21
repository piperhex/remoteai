import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createHostedNativePath } from './hostedConnectivity';
import type { HostedChannel } from '../../../../shared/platform/hostedChannel';
import type { NativePathEvent } from '../../../../shared/remote-chat/nativePath';
import type { BinaryChannel } from '../../../../shared/remote-chat/bulkTransport';
import { encodeBulkHeader } from '../../../../shared/remote-chat/bulkProtocol';
import { encodeNativeBulkBatch } from '../../../../shared/remote-chat/nativeBulkChannel';
import { encodeBase64 } from './hostedBytes';

interface OpenOptions {
  parent: HostedChannel<unknown>; command: string; args: { request: object };
  onEvent(event: NativePathEvent): void; onState(state: string): void;
}
const host = vi.hoisted(() => ({ open: vi.fn(), nativeInvoke: vi.fn() }));
vi.mock('../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: host.open }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: host.nativeInvoke, Channel: class {} }));
const parent = { result: null, request: vi.fn(), close: vi.fn() } satisfies HostedChannel<unknown>;
const paths: { options: OpenOptions; request: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }[] = [];
const cleanup: (() => void)[] = [];
const flush = async () => { for (let index = 0; index < 30; index++) await Promise.resolve(); };
const config = { secret: 'ab'.repeat(32), servers: ['udp://discovery.test:11010'], stunServers: [], expiresAt: 100_000 };

beforeEach(() => {
  vi.clearAllMocks(); paths.length = 0;
  host.nativeInvoke.mockRejectedValue(new Error('Browser must not invoke Tauri'));
  host.open.mockImplementation(async (options: OpenOptions) => {
    const channel = { options, request: vi.fn().mockResolvedValue(null), close: vi.fn().mockResolvedValue(undefined) };
    paths.push(channel);
    return { ...channel, result: 'host-handle' };
  });
});
afterEach(async () => { cleanup.splice(0).forEach(close => close()); await flush(); vi.useRealTimers(); });

it('forwards native diagnostics, messages and media through the owned host path and closes on host failure', async () => {
  const diagnostic = vi.fn(), message = vi.fn();
  const path = createHostedNativePath({ sessionId: 'session', desktop: false, config, diagnostic }, async () => parent);
  cleanup.push(() => path.close()); path.onMessage(message);
  await flush(); const channel = paths[0];
  expect(channel.options).toMatchObject({ parent, command: 'remote_native_path_open',
    args: { request: { sessionId: 'session', bulk: false } } });
  expect(JSON.stringify(channel.options.args)).not.toContain(config.secret);
  channel.options.onEvent({ type: 'open' }); path.send('你好'); await flush();
  expect(channel.request).toHaveBeenCalledWith('remote_native_path_send', { request: { text: '你好' } });
  channel.options.onEvent({ type: 'data', text: 'reply' }); expect(message).toHaveBeenCalledWith('reply');
  channel.options.onEvent({ type: 'punch', report: { stage: 'complete', attempt: 2 } });
  expect(diagnostic).toHaveBeenCalledWith('native-punch', expect.objectContaining({ attempt: 2 }));
  channel.request.mockResolvedValue({ urls: ['turn:127.0.0.1:45678'], username: 'local', credential: 'local' });
  const media = await path.openMedia('view'); await media?.status(); await media?.close();
  for (const action of ['open', 'status', 'close']) expect(channel.request).toHaveBeenCalledWith('remote_native_media',
    { request: { viewId: 'view', action } });
  channel.options.onState('closed'); expect(path.readyState).toBe('closed');
  expect(() => path.send('late')).toThrow(); expect(host.nativeInvoke).not.toHaveBeenCalled();
});

it('preserves encrypted bulk records and generation through hosted native transfers', async () => {
  let bulk!: BinaryChannel;
  const path = createHostedNativePath({ sessionId: 'session', desktop: false, config,
    bulkChannel: channel => { bulk = channel; } }, async () => parent);
  cleanup.push(() => path.close()); await flush(); const channel = paths[0];
  const id = '00112233-4455-4677-8899-aabbccddeeff';
  const header = encodeBulkHeader({ transferId: id, epoch: id, requestId: id, block: 0, offset: 0,
    length: 3, sequence: 1 });
  const record = new Uint8Array(header.length + 3 + 16); record.set(header);
  const encoded = encodeBase64(encodeNativeBulkBatch([record]));
  let reads = 0;
  channel.request.mockImplementation(async (command: string) => {
    if (command !== 'remote_native_bulk_receive') return;
    if (++reads === 1) return encoded;
    return new Promise(() => {});
  });
  channel.options.onEvent({ type: 'bulk', generation: 7 });
  const received = vi.fn(); bulk.onMessage(received); await flush();
  expect(received).toHaveBeenCalledWith(record);
  await bulk.sendBatch?.([record]);
  expect(channel.request).toHaveBeenCalledWith('remote_native_bulk_send', { generation: 7, data: encoded });
  path.close(); expect(bulk.readyState).toBe('closed');
});

it('closes a native stream opened after the viewer has already disposed it', async () => {
  let resolve!: (channel: HostedChannel<string>) => void;
  host.open.mockImplementation(() => new Promise(done => { resolve = done; }));
  const path = createHostedNativePath({ sessionId: 'session', desktop: false, config }, async () => parent);
  await flush(); path.close(); const close = vi.fn().mockResolvedValue(undefined);
  resolve({ result: 'late', request: vi.fn(), close }); await flush();
  expect(close).toHaveBeenCalled(); expect(path.readyState).toBe('closed');
});
