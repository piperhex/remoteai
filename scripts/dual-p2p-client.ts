import { keyPair } from '../shared/remote-chat/cipher';
import { HotLink } from '../shared/remote-chat/hotLink';
import { RtcPeer } from '../shared/remote-chat/rtcPeer';
import type { RpcMessage, Signal } from '../shared/remote-chat/protocol';
import { BULK_LIMITS } from '../shared/remote-chat/bulkLimits';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

const MIB = 1024 * 1024;
const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
type Side = 'host' | 'viewer';
type Traffic = { text: number; binary: number };
const speed = (bytes: number, start: number) => Number((bytes * 1000 / MIB / (performance.now() - start)).toFixed(3));

async function wait(ready: () => boolean) {
  const until = Date.now() + 30_000;
  while (!ready()) {
    if (Date.now() > until) throw new Error('P2P benchmark timed out');
    await delay(5);
  }
}

function observedPeer(traffic: Traffic[]) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  const count = { text: 0, binary: 0 };
  traffic.push(count);
  const observe = (channel: RTCDataChannel) => {
    const send = channel.send.bind(channel);
    const tracked = (bytes: string | ArrayBufferView) => {
      if (typeof bytes === 'string') { count.text += bytes.length; send(bytes); }
      else { count.binary += bytes.byteLength; send(bytes); }
    };
    channel.send = tracked as RTCDataChannel['send'];
    return channel;
  };
  const create = pc.createDataChannel.bind(pc);
  pc.createDataChannel = (label, options) => observe(create(label, options));
  pc.addEventListener('datachannel', ({ channel }) => observe(channel));
  return pc;
}

function setup() {
  const keys = { host: keyPair(random), viewer: keyPair(random) };
  const sessionId = crypto.randomUUID();
  const links = {} as Record<Side, HotLink>;
  const messages: Record<Side, RpcMessage[]> = { host: [], viewer: [] };
  const traffic: Record<Side, Traffic[]> = { host: [], viewer: [] };
  const errors: string[] = [];
  for (const side of ['host', 'viewer'] as const) {
    const target = side === 'host' ? 'viewer' : 'host';
    links[side] = new HotLink({ sessionId, desktop: side === 'host', secret: keys[side].secret,
      publicKey: keys[target].publicKey, iceServers: [], binaryBulk: true,
      createPeer: options => new RtcPeer(options, () => observedPeer(traffic[side])),
      signal: value => {
        const frame = value as { type: string; payload: string | Signal };
        queueMicrotask(() => {
          if (frame.type === 'relay') links[target].receive(frame.payload as string);
          if (frame.type === 'signal') void links[target].acceptSignal(frame.payload as Signal);
        });
      },
      relayBuffered: () => 0, message: message => messages[side].push(message), mode() {},
      error: error => { errors.push(error); console.error(side, error); },
    });
  }
  return { ...links, messages, traffic, errors };
}
type Pair = ReturnType<typeof setup>;

async function chat({ host, messages }: Pair, count: number) {
  const payload = bytesToHex(random(32 * 1024));
  const start = performance.now();
  for (let i = 0; i < count; i++) await host.send({ kind: 'event', event: i + payload });
  await wait(() => messages.viewer.length >= count);
  const result = speed(count * payload.length, start);
  for (let i = 0; i < count; i++) {
    const message = messages.viewer[i];
    if (message?.kind !== 'event' || message.event !== i + payload) throw new Error('Chat content or order changed');
  }
  return result;
}

async function download({ host, viewer, messages }: Pair, blocks: number) {
  const context = { transferId: crypto.randomUUID(), epoch: crypto.randomUUID(), manifestId: 'a'.repeat(64) };
  const source = await host.createBulkCipher(context);
  const sink = await viewer.createBulkCipher(context);
  const payload = random(16_000);
  const records = 64;
  const expected = sha256.create(), received = sha256.create();
  for (let i = 0; i < blocks * records; i++) expected.update(payload);
  let completed = 0;
  let failure: Error | undefined;
  const stop = viewer.bulk.listen(context.transferId, { path: 'direct', epoch: context.epoch,
    record: record => {
      const { header, bytes } = sink.decrypt(record);
      if (header.sequence !== ++completed || header.offset !== (completed - 1) % records * payload.length) {
        throw new Error('File sequence gap');
      }
      received.update(bytes);
      if (!(completed % records)) void viewer.send({ kind: 'event', event: completed / records });
    }, failed: error => { failure = error; } });
  const signal = new AbortController().signal;
  const batch = BULK_LIMITS.sendBatchRecords;
  try {
    const start = performance.now();
    for (let block = 0; block < blocks; block++) {
      if (block > 1) await wait(() => messages.host.length >= block - 1 || !!failure);
      if (failure) throw failure;
      const requestId = crypto.randomUUID();
      for (let i = 0; i < records; i += batch) {
        const frames = Array.from({ length: batch }, (_, index) => source.encrypt({
          block, requestId, offset: (i + index) * payload.length,
        }, payload));
        await host.bulk.sendBatch(frames, 'direct', signal);
      }
    }
    await wait(() => completed === blocks * records || !!failure);
    if (failure) throw failure;
    const result = speed(completed * payload.length, start);
    if (bytesToHex(expected.digest()) !== bytesToHex(received.digest())) throw new Error('File hash mismatch');
    return result;
  } finally { stop(); source.destroy(); sink.destroy(); }
}

/** Real Chromium ICE, SCTP and authenticated application frames. No server, disk or UI rendering in timed spans. */
export async function run(warmup: boolean) {
  const pair = setup();
  const { host, viewer, traffic, errors } = pair;
  try {
    await viewer.offer();
    await wait(() => host.bulk.shared && viewer.bulk.shared && host.bulk.path === 'direct'
      && viewer.bulk.path === 'direct');
    await delay(1200);
    host.setRelayQuotaBlocked(true); viewer.setRelayQuotaBlocked(true);
    const before = traffic.host.map(row => row.text);
    const chatMiBps = await chat(pair, warmup ? 12 : 96);
    const chatWire = traffic.host.map((row, i) => row.text - (before[i] ?? 0));
    const downloadMiBps = await download(pair, warmup ? 4 : 24);
    if (errors.length || host.connectionMode !== 'direct' || viewer.connectionMode !== 'direct') {
      throw new Error('Unexpected path failure ' + errors.join(','));
    }
    return { chatMiBps, downloadMiBps, chatWire, downloadWire: traffic.host.map(row => row.binary) };
  } finally { host.close(); viewer.close(); }
}
