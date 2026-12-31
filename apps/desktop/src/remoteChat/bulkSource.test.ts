import { afterEach, expect, it, vi } from 'vitest';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { BulkSource } from './bulkSource';
import { BulkCipher } from '../../../../shared/remote-chat/bulkCipher';
import { BulkTransport } from '../../../../shared/remote-chat/bulkTransport';
import { bulkCapability } from '../../../../shared/remote-chat/bulkControl';
import { BULK_LIMITS } from '../../../../shared/remote-chat/bulkLimits';
import { BULK_HEADER_BYTES, BULK_TAG_BYTES } from '../../../../shared/remote-chat/bulkProtocol';
import { manifestHasher } from '../../../../shared/remote-chat/downloadManifest';
import type { ChatLink } from '../../../../shared/remote-chat/link';
import { bulkScheduler } from '../../../../shared/remote-chat/bulkScheduler';
import { nativeSenderFixture } from './bulkNativeTestFixture';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), request: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { request: mocks.request } }));
vi.mock('../api/backend', () => ({ isDesktopApp: true }));
vi.mock('../../../../shared/platform/localBackend', async () => await import('../api/backend'));
vi.mock('../../../../shared/remote-chat/policy', () => ({
  getChatPolicy: () => ({ fileBulkEnabled: 1 }), fileDownloadByteLimit: () => 10 * 1024 * 1024,
}));

const sources: BulkSource[] = [];
afterEach(() => { sources.splice(0).forEach(source => source.close()); vi.clearAllMocks(); });

function fixture(route: 'rtc' | 'native' = 'rtc') {
  const bytes = new Uint8Array(50_000).fill(59);
  const dimensions = { size: bytes.length, blockSize: 1024 * 1024, blockCount: 1 };
  const hash = sha256(bytes);
  const manifest = { ...dimensions, version: 1 as const, algorithm: 'sha256' as const,
    manifestId: bytesToHex(manifestHasher(dimensions).update(hash).update(hash).digest()),
    fileHash: bytesToHex(hash), sourceVersion: 'source' };
  mocks.request.mockImplementation(async request => request.operation === 'fileManifest' ? manifest : undefined);
  mocks.invoke.mockImplementation(nativeSenderFixture(() => bytes));
  const transferId = crypto.randomUUID(), epoch = crypto.randomUUID(), id = crypto.randomUUID();
  const context = { transferId, epoch, manifestId: manifest.manifestId,
    desktopKey: 'host', clientKey: 'viewer', sessionId: 'authenticated-session' };
  const root = new Uint8Array(32).fill(8);
  const receiver = new BulkCipher(root, { ...context, desktop: false });
  const records: Uint8Array[] = [];
  const transport = new BulkTransport();
  transport.attach({ readyState: 'open', bufferedAmount: 0, maxRecordBytes: 1024,
    send: record => { records.push(receiver.decrypt(record).bytes); }, close() {}, onMessage() {},
    onLow: () => () => undefined, onClose() {} }, route);
  transport.setMode('direct');
  const link = { bulk: transport, connectionMode: 'direct', send: vi.fn(async () => undefined),
    createBulkCipher: () => new BulkCipher(root, { ...context, desktop: true }) };
  const source = new BulkSource(link as unknown as ChatLink, 'peer'); sources.push(source);
  const control = (body: object) => source.execute({ kind: 'request', id: crypto.randomUUID(), method: 'request', body });
  return { source, link, transport, records, bytes, manifest, control, epoch, transferId,
    open: { action: 'open', transferId, epoch, id, path: 'direct', capability: bulkCapability('idb-atomic', 1024) } };
}

it.each(['before', 'after'])('pins the sender when RTC opens %s file negotiation on mesh', async when => {
  const test = fixture('native');
  const target = { peer: 'native-rtc', channel: 'file' };
  const rtc = { readyState: 'open', bufferedAmount: 0, maxRecordBytes: 8192, nativeRtcHandle: target,
    send: vi.fn(), close() {}, onMessage() {}, onLow: () => () => undefined, onClose() {} };
  const ipc = nativeSenderFixture(() => test.bytes);
  const overhead = BULK_HEADER_BYTES + BULK_TAG_BYTES;
  const count = Math.ceil(test.bytes.length / (rtc.maxRecordBytes - overhead));
  const direct = vi.fn((_target: typeof target) => ({
    usefulBytes: test.bytes.length, wireBytes: test.bytes.length + count * overhead,
  }));
  mocks.invoke.mockImplementation((command, args) => command === 'codex_gui_file_bulk_sender_send'
    ? direct(args.request.target) : ipc(command, args));
  test.transport.share();
  if (when === 'before') test.transport.attach(rtc);
  const opened = await test.control({ ...test.open, capability: bulkCapability('synced-file') });
  expect(opened.error).toBeUndefined();
  if (when === 'after') test.transport.attach(rtc);
  const request = { action: 'request', transferId: test.transferId, epoch: test.epoch,
    manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: 1,
    block: 0, granted: test.bytes.length };
  expect((await test.control(request)).error).toBeUndefined();
  if (when === 'before') {
    await vi.waitFor(() => expect(direct).toHaveBeenCalledExactlyOnceWith(target));
    expect(test.records).toHaveLength(0);
  } else {
    await vi.waitFor(() => expect(test.records.reduce((sum, bytes) => sum + bytes.length, 0)).toBe(test.bytes.length));
    expect(direct).not.toHaveBeenCalled();
  }
  expect(opened.data).toMatchObject({ capability: { recordBytes: when === 'before' ? 8192 : 1024 } });
  expect(rtc.send).not.toHaveBeenCalled();
  expect(test.link.send).not.toHaveBeenCalled();
});

it.each(['complete', 'cancel'] as const)('finishes a native block before starting the next on %s', async action => {
  const test = fixture('native');
  test.transport.share();
  test.transport.attach({ readyState: 'open', bufferedAmount: 0,
    nativeRtcHandle: { peer: 'rtc', channel: 'file' }, send: vi.fn(), close() {}, onMessage() {},
    onLow: () => () => undefined, onClose() {} });
  const { blockBytes, recordBytes, sendBatchRecords } = BULK_LIMITS;
  const payload = recordBytes - BULK_HEADER_BYTES - BULK_TAG_BYTES;
  mocks.request.mockResolvedValue({ ...test.manifest, blockCount: 2, size: 2 * blockBytes });
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  const batches: number[] = [];
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command !== 'codex_gui_file_bulk_sender_send') return;
    expect(args.request.shared).toBe(true);
    const { source, offset } = args.request.batch;
    batches.push(source.block);
    if (batches.length === 1) await blocked;
    const usefulBytes = Math.min(blockBytes - offset, payload * sendBatchRecords);
    return { usefulBytes, wireBytes: usefulBytes + Math.ceil(usefulBytes / payload) * (recordBytes - payload) };
  });
  const opened = await test.control({ ...test.open, capability: bulkCapability('synced-file') });
  expect(opened.error).toBeUndefined();
  for (const block of [0, 1]) {
    const response = await test.control({ action: 'request', transferId: test.transferId, epoch: test.epoch,
      manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: block + 1,
      block, granted: (block + 1) * blockBytes });
    expect(response.error).toBeUndefined();
  }
  await vi.waitFor(() => expect(batches).toEqual([0]));
  if (action === 'cancel') await test.control({ action: 'cancel', transferId: test.transferId, epoch: test.epoch });
  resume();
  await vi.waitFor(() => expect(bulkScheduler.usage.memoryBytes).toBe(0));
  expect(batches).toEqual(action === 'cancel' ? [0] : [0, 0, 0, 0, 0, 1, 1, 1, 1, 1]);
});

it('drains the next credited block on a second native SCTP channel while the first is congested', async () => {
  const test = fixture();
  test.transport.share();
  for (const peer of ['first', 'second']) test.transport.attach({ readyState: 'open', bufferedAmount: 0,
    nativeRtcHandle: { peer, channel: 'file' }, send: vi.fn(), close() {}, onMessage() {},
    onLow: () => () => undefined, onClose() {} }, 'rtc', peer === 'second');
  test.transport.setDirectPaths('rtc', 'rtc');
  const { blockBytes, recordBytes, sendBatchRecords } = BULK_LIMITS;
  mocks.request.mockResolvedValue({ ...test.manifest, blockCount: 2, size: 2 * blockBytes });
  const payload = recordBytes - BULK_HEADER_BYTES - BULK_TAG_BYTES;
  let resume!: () => void;
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  const batches: string[] = [];
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command !== 'codex_gui_file_bulk_sender_send') return;
    const { target, batch } = args.request;
    batches.push(target.peer);
    if (target.peer === 'first') await blocked;
    const usefulBytes = Math.min(blockBytes - batch.offset, payload * sendBatchRecords);
    return { usefulBytes, wireBytes: usefulBytes + Math.ceil(usefulBytes / payload) * (recordBytes - payload) };
  });
  try {
    const opened = await test.control({ ...test.open, capability: bulkCapability('synced-file') });
    expect(opened.error).toBeUndefined();
    for (const block of [0, 1]) await test.control({ action: 'request', transferId: test.transferId, epoch: test.epoch,
      manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: block + 1,
      block, granted: (block + 1) * blockBytes });
    await vi.waitFor(() => expect(batches).toEqual(['first', ...Array(5).fill('second')]));
  } finally { resume(); }
  await vi.waitFor(() => expect(bulkScheduler.usage.memoryBytes).toBe(0));
  expect(batches).toHaveLength(10);
  expect(test.link.send).not.toHaveBeenCalled();
});

it('fences a retired Rust RTC sender even when the shared mesh remains available', async () => {
  const test = fixture('native');
  test.transport.share();
  const attach = (peer: string) => test.transport.attach({ readyState: 'open', bufferedAmount: 0,
    nativeRtcHandle: { peer, channel: 'file' }, send: vi.fn(), close() {}, onMessage() {},
    onLow: () => () => undefined, onClose() {} });
  attach('original');
  expect((await test.control(test.open)).error).toBeUndefined();
  attach('replacement');
  await test.control({ action: 'request', transferId: test.transferId, epoch: test.epoch,
    manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: 1,
    block: 0, granted: test.bytes.length });
  await vi.waitFor(() => expect(test.link.send).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'event', event: expect.objectContaining({ params: expect.objectContaining({ code: 'PATH_UNAVAILABLE' }) }),
  })));
  expect(test.transport.path).toBe('direct');
  expect(test.records).toHaveLength(0);
  expect(mocks.invoke.mock.calls.map(([command]) => command)).toEqual(['codex_gui_file_bulk_sender_open']);
});

it.each(['shared', 'legacy'])('reads verified IPC blocks once at the negotiated %s record size', async mode => {
  const test = fixture();
  if (mode === 'shared') test.transport.share();
  expect((await test.control(test.open)).error).toBeUndefined();
  const request = { action: 'request', transferId: test.transferId, epoch: test.epoch,
    manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: 1, block: 0,
    granted: test.bytes.length };
  expect((await test.control(request)).error).toBeUndefined();
  expect((await test.control(request)).error).toBeUndefined();
  await vi.waitFor(() => expect(test.records.reduce((sum, bytes) => sum + bytes.length, 0)).toBe(test.bytes.length));
  expect(mocks.invoke.mock.calls.filter(([command]) => command === 'codex_gui_file_bulk_sender_open')).toHaveLength(1);
  expect(mocks.invoke.mock.calls.filter(([command]) => command === 'codex_gui_file_bulk_sender_read')).toHaveLength(4);
  expect(mocks.invoke.mock.calls.some(([command]) => command === 'codex_gui_file_bulk_read')).toBe(false);
  expect(test.records.every(bytes => bytes.length <= 1024 - 88)).toBe(true);
  const joined = new Uint8Array(test.bytes.length); let offset = 0;
  test.records.forEach(bytes => { joined.set(bytes, offset); offset += bytes.length; });
  expect(joined).toEqual(test.bytes);
  test.source.close();
  await vi.waitFor(() => expect(bulkScheduler.usage.memoryBytes).toBe(0));
});

it('fences source reads and releases the global file slot when a path changes', async () => {
  const test = fixture(); await test.control(test.open);
  test.transport.setMode('relay');
  const response = await test.control({ action: 'request', transferId: test.transferId, epoch: test.epoch });
  expect(response.error).toBe('EPOCH_EXPIRED');
  expect(mocks.invoke.mock.calls.some(([command]) => command === 'codex_gui_file_bulk_sender_read')).toBe(false);
  expect(mocks.request).toHaveBeenCalledWith(expect.objectContaining({ operation: 'fileClose' }));
});

it('reports SOURCE_CHANGED and stops the transfer without sending payload bytes', async () => {
  const test = fixture(); await test.control(test.open);
  mocks.invoke.mockRejectedValue('SOURCE_CHANGED');
  await test.control({ action: 'request', transferId: test.transferId, epoch: test.epoch,
    manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: 1,
    block: 0, granted: test.bytes.length });
  await vi.waitFor(() => expect(test.link.send).toHaveBeenCalledWith(expect.objectContaining({
    kind: 'event', event: expect.objectContaining({ params: expect.objectContaining({ code: 'SOURCE_CHANGED' }) }),
  })));
  expect(test.records).toHaveLength(0);
});

it('deduplicates OPEN but rejects a cancelled epoch instead of resetting its nonce counter', async () => {
  const test = fixture();
  expect((await test.control(test.open)).error).toBeUndefined();
  expect((await test.control(test.open)).error).toBeUndefined();
  expect(mocks.request).toHaveBeenCalledTimes(1);
  await test.control({ action: 'cancel', transferId: test.transferId, epoch: test.epoch });
  expect((await test.control(test.open)).error).toBe('REPLAY');
  expect((await test.control({ ...test.open, epoch: crypto.randomUUID() })).error).toBeUndefined();
});

it('interleaves bounded batches from two files and releases their shared memory reservations', async () => {
  const first = fixture(), second = fixture();
  for (const test of [first, second]) {
    expect((await test.control(test.open)).error).toBeUndefined();
    expect((await test.control({ action: 'request', transferId: test.transferId, epoch: test.epoch,
      manifestId: test.manifest.manifestId, requestId: crypto.randomUUID(), requestNumber: 1,
      block: 0, granted: test.bytes.length })).error).toBeUndefined();
  }
  await vi.waitFor(() => {
    expect(first.records.length).toBeGreaterThan(0); expect(second.records.length).toBeGreaterThan(0);
  });
  for (const test of [first, second]) {
    await vi.waitFor(() => expect(test.records.reduce((sum, bytes) => sum + bytes.length, 0)).toBe(test.bytes.length));
    test.source.close();
  }
  await vi.waitFor(() => expect(bulkScheduler.usage.memoryBytes).toBe(0));
});
