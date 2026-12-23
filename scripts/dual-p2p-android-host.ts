import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { keyPair } from '../shared/remote-chat/cipher';
import { HotLink } from '../shared/remote-chat/hotLink';
import { RtcPeer } from '../shared/remote-chat/rtcPeer';
import type { Signal, RpcRequest } from '../shared/remote-chat/protocol';
import { bulkCapability, type BulkOpen, type BulkRequest } from '../shared/remote-chat/bulkControl';
import { BULK_LIMITS } from '../shared/remote-chat/bulkLimits';
import { BULK_HEADER_BYTES, BULK_TAG_BYTES, negotiateBulk } from '../shared/remote-chat/bulkProtocol';
import { manifestHasher } from '../shared/remote-chat/downloadManifest';
import { DEFAULT_CHAT_POLICY } from '../shared/remote-chat/policy';

function fixture() {
  const name = 'remoteai-dual-p2p-fixture.bin';
  const block = new Uint8Array(BULK_LIMITS.blockBytes).fill(65);
  const hash = sha256(block), whole = sha256.create();
  const dimensions = { size: block.length * 32, blockCount: 32, blockSize: block.length };
  const digest = manifestHasher(dimensions);
  for (let i = 0; i < dimensions.blockCount; i++) { whole.update(block); digest.update(hash); }
  const fileHash = whole.digest(), hashes = Array(dimensions.blockCount).fill(bytesToHex(hash));
  const manifestId = bytesToHex(digest.update(fileHash).digest());
  const manifest = { ...dimensions, manifestId, version: 1, algorithm: 'sha256', sourceVersion: 'fixture',
    fileHash: bytesToHex(fileHash) };
  return { block, manifest, hashes, name };
}

// A fixed in-memory file exercises the real Android downloader and the shared wire protocol.
// No disk access, desktop IPC, user account, production signaling or private file data is involved.
function fileSource(link: HotLink, file: ReturnType<typeof fixture>) {
  const { block, manifest, hashes, name } = file;
  const { manifestId } = manifest;
  type Cipher = Awaited<ReturnType<HotLink['createBulkCipher']>>;
  let transfer: { epoch: string; payload: number; cipher: Cipher } | undefined;
  let queue = Promise.resolve();
  async function send({ epoch, block: index, requestId }: BulkRequest) {
    const active = transfer;
    if (!active || epoch !== active.epoch || index < 0 || index >= hashes.length) return;
    const signal = new AbortController().signal;
    const batch = BULK_LIMITS.sendBatchRecords;
    for (let offset = 0; offset < block.length;) {
      if (active !== transfer) return;
      const records = [];
      while (offset < block.length && records.length < batch) {
        const part = block.subarray(offset, offset + active.payload);
        records.push(active.cipher.encrypt({ block: index, requestId, offset }, part));
        offset += part.length;
      }
      await link.bulk.sendBatch(records, 'direct', signal);
    }
  }
  return async ({ method, body }: RpcRequest) => {
    if (method === 'connect') return { protocolVersion: 1, fileBulkV1: true, approvals: [] };
    const request = body as BulkRequest & BulkOpen & { operation: string; action: string };
    const { operation, action, transferId, epoch, path } = request;
    if (operation === 'downloadOpen') return { id: crypto.randomUUID(), name, size: manifest.size,
      mimeType: 'application/octet-stream', revision: 'fixture' };
    if (operation === 'fileClose') return null;
    if (operation !== 'fileBulk') throw new Error('Unexpected operation ' + operation);
    if (action === 'open' && path === 'direct') {
      const capability = negotiateBulk(bulkCapability('synced-file'), request.capability);
      const cipher = await link.createBulkCipher({ transferId, epoch, manifestId });
      transfer = { cipher, epoch, payload: capability.recordBytes - BULK_HEADER_BYTES - BULK_TAG_BYTES };
      return { transferId, epoch, path, capability, manifest };
    }
    if (action === 'page') return { manifestId, page: 0, totalPages: 1, hashes };
    if (action === 'request') {
      queue = queue.then(() => send(request)).catch(error => console.error(String(error)));
    } else if (action === 'cancel' && transfer?.epoch === epoch) {
      transfer.cipher.destroy();
      transfer = undefined;
    }
    return null;
  };
}

export function start(url: string) {
  const socket = new WebSocket(url);
  const file = fixture();
  const keys = keyPair(size => crypto.getRandomValues(new Uint8Array(size)));
  let link: HotLink | undefined;
  const signal = (frame: object) => socket.send(JSON.stringify(frame));
  socket.onopen = () => signal({ type: 'authenticate', role: 'desktop', deviceId: 'computer',
    publicKey: keys.publicKey, transportVersion: 2, policy: { ...DEFAULT_CHAT_POLICY, fileBulkEnabled: 1 } });
  socket.onmessage = ({ data }) => {
    const frame = JSON.parse(data);
    if (frame.type === 'registered') { console.info('Android P2P fixture ready', file.manifest.fileHash); return; }
    if (frame.type === 'peer-open') {
      const { sessionId, publicKey } = frame;
      const channel = new HotLink({ sessionId, desktop: true, publicKey, secret: keys.secret, signal,
        createPeer: options => new RtcPeer(options, () => new RTCPeerConnection({ iceServers: [] })),
        binaryBulk: true, iceServers: [], relayBuffered: () => socket.bufferedAmount, mode: mode => console.info(mode),
        error: issue => console.error(issue), message: message => {
          if (message.kind !== 'request') return;
          void reply(message).then(value => channel.send({ kind: 'response', id: message.id, data: value }))
            .catch(error => console.error(String(error)));
        } });
      const reply = fileSource(channel, file);
      link = channel;
      signal({ type: 'signal', sessionId, payload: { kind: 'key', key: keys.publicKey } });
    } else if (frame.type === 'signal') void link?.acceptSignal(frame.payload as Signal);
    else if (frame.type === 'relay') link?.receive(frame.payload);
    else if (frame.type === 'peer-close') { link?.close(false); link = undefined; }
  };
}
