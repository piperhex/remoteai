import { invoke } from '@tauri-apps/api/core';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import { keyPair } from '../../../../shared/remote-chat/cipher';
import { BulkCipher } from '../../../../shared/remote-chat/bulkCipher';
import type { NativeChatTarget, NativeSessionCipher, SessionOptions, TransferCipherContext }
  from '../../../../shared/remote-chat/nativeSessionCipher';

const MAX_BATCH = 32;
// NativePackets bounds each direction to 96 operations, including control-frame reservations.
const MAX_PENDING = 192;
type Operation = { kind: 'encrypt'; text: string; compress: boolean } | { kind: 'decrypt'; payload: string }
  | { kind: 'send'; text: string; compress: boolean; target: NativeChatTarget };
interface Pending {
  operation: Operation; resolve: (value: string | null) => void; reject: (reason: unknown) => void;
}
interface PacketQueue { items: Pending[]; running?: Promise<void>; peer?: string }

/** Batch IPC without a timer; key derivation, nonce allocation, replay checks and AEAD stay in Rust. */
class DesktopSessionCipher implements NativeSessionCipher {
  readonly native = true;
  readonly handle: Promise<string>;
  // Each peer can wait for SCTP capacity independently. Rust still serializes nonce allocation.
  private readonly direct = new Map<string, PacketQueue>();
  private readonly codec: PacketQueue = { items: [] };
  private closed = false;
  private pending = 0;

  constructor(options: SessionOptions, private readonly batchObserved?: (packets: number) => void) {
    const secret = Array.from(options.secret);
    this.handle = invoke<string>('remote_chat_crypto_open', { request: {
      secret, publicKey: options.publicKey, sessionId: options.sessionId, desktop: options.desktop,
    } }).finally(() => secret.fill(0));
    // Opening can reject before a first packet arrives. Packet operations still receive the original rejection.
    void this.handle.catch(() => {});
  }

  async encrypt(text: string, compress = false) {
    const result = await this.run({ kind: 'encrypt', text, compress });
    if (result === null) throw new Error('CHAT_PACKET_CODEC');
    return result;
  }
  decrypt(payload: string) { return this.run({ kind: 'decrypt', payload }); }
  async sendDirect(target: NativeChatTarget, text: string, compress = false) {
    await this.run({ kind: 'send', text, compress, target });
  }

  private run(operation: Operation) {
    if (this.closed || this.pending >= MAX_PENDING) return Promise.reject(new Error('CHAT_PACKET_CODEC'));
    this.pending++;
    const queue = operation.kind === 'send' ? this.sendQueue(operation.target.peer) : this.codec;
    const result = new Promise<string | null>((resolve, reject) => {
      queue.items.push({ operation, resolve, reject });
    });
    this.schedule(queue);
    return result.finally(() => { this.pending--; });
  }

  private sendQueue(peer: string) {
    const current = this.direct.get(peer);
    if (current) return current;
    const queue: PacketQueue = { items: [], peer };
    this.direct.set(peer, queue);
    return queue;
  }

  private schedule(queue: PacketQueue) {
    if (this.closed || queue.running) return;
    queue.running = this.drain(queue).catch(error => {
      queue.items.splice(0).forEach(item => item.reject(error));
    }).finally(() => {
      queue.running = undefined;
      if (queue.items.length) this.schedule(queue);
      else if (queue.peer !== undefined) this.direct.delete(queue.peer);
    });
  }

  private async drain(queue: PacketQueue) {
    const id = await this.handle;
    // Take the next batch only after the previous IPC completes. Producers yield between fragments,
    // so freezing batches in each microtask otherwise creates a queue of one-packet IPC calls.
    while (queue.items.length) await this.processBatch(id, queue.items.splice(0, MAX_BATCH));
  }

  private async processBatch(id: string, batch: Pending[]) {
    try {
      if (this.closed) throw new Error('CHAT_PACKET_CODEC');
      this.batchObserved?.(batch.length);
      const result = await invoke<(string | null)[]>('remote_chat_crypto_batch', {
        id, operations: batch.map(item => item.operation),
      });
      if (this.closed || result.length !== batch.length) throw new Error('CHAT_PACKET_CODEC');
      batch.forEach((item, index) => item.resolve(result[index]));
    } catch (error) { batch.forEach(item => item.reject(error)); }
  }

  async createBulkCipher(context: TransferCipherContext) {
    if (this.closed) throw new Error('CHAT_PACKET_CODEC');
    const keys = await invoke<{ sendKey: number[]; receiveKey: number[] }>('remote_chat_crypto_bulk_keys', {
      id: await this.handle, context,
    });
    const sendKey = Uint8Array.from(keys.sendKey), receiveKey = Uint8Array.from(keys.receiveKey);
    try {
      if (this.closed) throw new Error('CHAT_PACKET_CODEC');
      return new BulkCipher({ sendKey, receiveKey }, context);
    } finally { keys.sendKey.fill(0); keys.receiveKey.fill(0); sendKey.fill(0); receiveKey.fill(0); }
  }

  destroy() {
    if (this.closed) return;
    this.closed = true;
    const queues = [this.codec, ...this.direct.values()];
    for (const queue of queues) {
      queue.items.splice(0).forEach(item => item.reject(new Error('CHAT_PACKET_CODEC')));
    }
    void Promise.all(queues.map(queue => queue.running))
      .then(() => this.handle).then(id => invoke('remote_chat_crypto_close', { id }))
      .catch(() => { /* A closed application or failed open has no reachable native session. */ });
  }
}

export async function createDesktopKeyPair() {
  if (!isDesktopApp) return keyPair(size => crypto.getRandomValues(new Uint8Array(size)));
  const pair = await invoke<{ secret: number[]; publicKey: string }>('remote_chat_crypto_keypair');
  const secret = Uint8Array.from(pair.secret); pair.secret.fill(0);
  return { secret, publicKey: pair.publicKey };
}

/** Hosted pages keep browser crypto even inside older WebViews that expose a native bridge. */
export const desktopSessionCrypto = isDesktopApp ? {
  createSessionCipher: createDesktopSessionCipher,
  createKeyPair: createDesktopKeyPair,
} : {};

export function createDesktopSessionCipher(options: SessionOptions, batchObserved?: (packets: number) => void) {
  return new DesktopSessionCipher(options, batchObserved);
}
