import { HotLink } from '../../../shared/remote-chat/hotLink';
import { ConnectionAttempts } from '../../../shared/remote-chat/connectionAttempts';
import { BULK_LIMITS } from '../../../shared/remote-chat/bulkLimits';
import { BulkCredit } from '../../../shared/remote-chat/bulkScheduler';
import { RtcPeer } from '../../../shared/remote-chat/rtcPeer';
import { FileRelay } from '../../../shared/remote-chat/fileRelay';
import { DEFAULT_CHAT_POLICY, setChatPolicy } from '../../../shared/remote-chat/policy';
import { keyPair } from '../../../shared/remote-chat/cipher';
import type { RpcMessage, Signal } from '../../../shared/remote-chat/protocol';
import type { BinaryChannel } from '../../../shared/remote-chat/bulkTransport';

type Side = 'host' | 'viewer';
const opposite = (side: Side): Side => side === 'host' ? 'viewer' : 'host';
const wait = async (condition: () => boolean) => {
  const deadline = Date.now() + 15_000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error('Harness timeout');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

async function transfer(links: Record<Side, HotLink>, messages: Record<Side, RpcMessage[]>,
  path: 'direct' | 'relay', blocks: number) {
  const context = { transferId: crypto.randomUUID(), epoch: crypto.randomUUID(), manifestId: 'f'.repeat(64) };
  const source = await links.host.createBulkCipher(context);
  const receiver = await links.viewer.createBulkCipher(context);
  const payload = new Uint8Array(16_000).fill(73);
  const parts = 64;
  const blockBytes = parts * payload.length;
  const total = blocks * blockBytes;
  const failed: string[] = [];
  let bytes = 0;
  let chatBeforeFinish = 0;
  // Mirror the download receiver's two-block window. Return cumulative credit over the encrypted chat path.
  const credit = new BulkCredit(context.epoch);
  const windowBytes = 2 * blockBytes;
  credit.update(context.epoch, windowBytes);
  const unlisten = links.viewer.bulk.listen(context.transferId, {
    epoch: context.epoch, path,
    record: record => {
      const decoded = receiver.decrypt(record);
      bytes += decoded.bytes.length;
      if (bytes === total) chatBeforeFinish = messages.viewer.length;
      if (bytes % blockBytes === 0 && bytes + windowBytes <= total) {
        void links.viewer.send({ kind: 'event', event: bytes + windowBytes }).catch(() => failed.push('CREDIT'));
      }
    },
    failed: error => failed.push(error.code),
  });
  try {
    const signal = new AbortController().signal;
    for (let block = 0; block < blocks; block++) {
      if (credit.available < blockBytes) {
        await wait(() => messages.host.length > 0 || failed.length > 0);
        if (failed.length) break;
        const grant = messages.host.shift();
        if (grant?.kind !== 'event' || typeof grant.event !== 'number') throw new Error('Missing block credit');
        credit.update(context.epoch, grant.event);
      }
      const requestId = crypto.randomUUID();
      const batch = BULK_LIMITS.sendBatchRecords;
      for (let part = 0; part < parts; part += batch) {
        const frames = Array.from({ length: batch }, (_, index) =>
          source.encrypt({ requestId, block, offset: (part + index) * payload.length }, payload));
        credit.consume(batch * payload.length);
        await links.host.bulk.sendBatch(frames, path, signal);
        await links.host.send({ kind: 'event', event: 'chat-during-download' });
      }
    }
    await wait(() => bytes === total || failed.length > 0);
    return { bytes, failed, chatBeforeFinish };
  } finally { unlisten(); source.destroy(); receiver.destroy(); }
}

async function exerciseRecovery(setup: ReturnType<typeof createPair>) {
  const { links, attempts, peers, messages, binary, records } = setup;
  if (records.some(count => count === 0)) throw new Error('Both peers must carry download data');
  peers.host[0].close();
  await wait(() => Object.values(attempts).every(history =>
    history.directPaths().map(path => path.state).join() === 'retry,connected'));
  if (links.viewer.connectionMode !== 'direct' || links.host.bulk.path !== 'direct') {
    throw new Error('Losing a peer should not move the remaining connection to relay');
  }
  messages.host.length = 0;
  const survivor = await transfer(links, messages, 'direct', 2);
  if (survivor.bytes !== 2 * 64 * 16_000 || survivor.failed.length) throw new Error('Survivor transfer failed');
  const before = records[1];
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, p2pRetryIntervalSeconds: 1, p2pDisconnectGraceSeconds: 1 });
  await wait(() => Object.values(links).every(link => link.bulk.parallelFiles));
  const healed = await transfer(links, messages, 'direct', 2);
  if (healed.failed.length || healed.bytes !== survivor.bytes || records[1] <= before || !records[2]) {
    throw new Error('Repaired and surviving sockets must both carry data');
  }
  for (const channels of Object.values(binary)) channels.forEach(channel => channel.close());
}

function createPair(url: string, direct: boolean, legacy?: Side) {
  const sessionId = crypto.randomUUID();
  const random = (length: number) => crypto.getRandomValues(new Uint8Array(length));
  const keys = { host: keyPair(random), viewer: keyPair(random) };
  const links = {} as Record<Side, HotLink>;
  const peers: Record<Side, RtcPeer[]> = { host: [], viewer: [] };
  const binary: Record<Side, BinaryChannel[]> = { host: [], viewer: [] };
  const attempts = { host: new ConnectionAttempts(), viewer: new ConnectionAttempts() };
  const records = [0, 0];
  const messages: Record<Side, RpcMessage[]> = { host: [], viewer: [] };
  const errors: string[] = [];
  for (const side of ['host', 'viewer'] as const) {
    const target = opposite(side);
    const relay = new FileRelay({ sessionId, url: () => url,
      fallback: { available: () => false, send: async () => { throw new Error('Chat bulk fallback'); } },
      record: bytes => links[side].bulk.receive(bytes, 'relay'), changed: () => links[side]?.bulk.relayChanged(),
      quota: () => { throw new Error('Unexpected quota'); },
    });
    links[side] = new HotLink({ sessionId, desktop: side === 'host', secret: keys[side].secret,
      publicKey: keys[target].publicKey, iceServers: [], binaryBulk: true,
      bulkRelay: relay, sharedBulk: side !== legacy, attempts: attempts[side],
      createPeer: options => {
        if (!direct) throw new Error('Relay-only fixture');
        const peer = new RtcPeer({ ...options, bulkChannel: channel => {
          const index = binary[side].push(channel) - 1;
          const send = channel.send;
          if (side === 'host') {
            records[index] = 0;
            channel.send = bytes => { records[index]++; send(bytes); };
          }
          options.bulkChannel?.(channel);
        } }, () => new RTCPeerConnection({ iceServers: [] }));
        peers[side].push(peer); return peer;
      },
      signal: value => {
        const frame = value as { type: string; payload: string | Signal };
        queueMicrotask(() => {
          if (frame.type === 'relay') links[target].receive(frame.payload as string);
          if (frame.type === 'signal') void links[target].acceptSignal(frame.payload as Signal);
        });
      },
      relayBuffered: () => 0, message: message => messages[side].push(message),
      mode() {}, error: error => errors.push(error),
    });
    relay.configure({ version: 1, ticket: side });
  }
  return { links, attempts, peers, messages, binary, records, errors };
}

async function exercise(url: string, direct: boolean, legacy?: Side) {
  const pair = createPair(url, direct, legacy);
  const { links, peers, messages, records, errors } = pair;
  try {
    await links.viewer.offer();
    await wait(() => links.host.connectionMode !== 'connecting' && links.viewer.connectionMode !== 'connecting');
    await wait(() => links.host.bulk.path === (direct ? 'direct' : 'relay')
      && links.viewer.bulk.path === (direct ? 'direct' : 'relay'));
    const blocks = direct && !legacy ? 16 : 4;
    const result = await transfer(links, messages, direct ? 'direct' : 'relay', blocks);
    if (direct) {
      if (peers.host.length !== 2 || peers.viewer.length !== 2) {
        throw new Error('Unexpected number of negotiated peers');
      }
      if (legacy) { peers.host[1].close(); peers.viewer[1].close(); }
      else await exerciseRecovery(pair);
      await wait(() => links.host.bulk.path === 'relay' && links.viewer.bulk.path === 'relay');
      await links.host.send({ kind: 'event', event: 'chat-after-file-close' });
      await wait(() => messages.viewer.some(message =>
        message.kind === 'event' && message.event === 'chat-after-file-close'));
    }
    return { ...result, records, errors, chat: messages.viewer.length, peers: peers.viewer.length,
      mode: links.viewer.connectionMode };
  } finally { links.host.close(); links.viewer.close(); setChatPolicy(DEFAULT_CHAT_POLICY); }
}
declare global { interface Window { exerciseFileConnections: typeof exercise } }
window.exerciseFileConnections = exercise;
