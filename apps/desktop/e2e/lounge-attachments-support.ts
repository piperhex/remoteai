import type { BrowserContext } from '@playwright/test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { decodeRelay } = require('../../../shared/remote-chat/relayWire') as
  typeof import('../../../shared/remote-chat/relayWire');
const { decodeBulkRelay } = require('../../../shared/remote-chat/bulkRelayWire') as
  typeof import('../../../shared/remote-chat/bulkRelayWire');
const { DEFAULT_CHAT_POLICY } = require('../../../shared/chat/chatPolicy') as
  typeof import('../../../shared/chat/chatPolicy');

export interface BrokerRoute {
  send(message: string | Buffer): void;
  onClose(fn: () => void): void;
  onMessage(fn: (message: string | Buffer) => void): void;
}
interface Endpoint { route: BrokerRoute; key: string; device: string; recovery: boolean; images: boolean }
interface Search { target: Endpoint; fileId: string; id: string; candidates: Set<Endpoint> }

/** Coordinator fixture; production ChatLink encryption, WebRTC, chunking and download sinks remain real. */
export class AttachmentBroker {
  constructor(private readonly policy: Partial<typeof DEFAULT_CHAT_POLICY> = {}) {}
  private readonly endpoints = new Map<string, Endpoint>();
  private readonly pairs = new Map<string, [Endpoint, Endpoint]>();
  private readonly searches = new Map<string, Search>();
  private readonly delayedSignals: (() => void)[] = [];
  private readonly heldRequests: { reject: () => void; resume: () => void }[] = [];
  holdRequests = false;
  binaryImages = false;
  binaryRecords = 0;
  readonly imageSessions: string[] = [];
  readonly attachmentRequests: string[] = [];
  get waiting() { return this.heldRequests.length; }
  rejectNext() { this.heldRequests.shift()?.reject(); }
  resumeHeld() {
    this.holdRequests = false;
    for (const request of this.heldRequests.splice(0)) request.resume();
  }
  disconnectPairs() {
    for (const [sessionId, endpoints] of this.pairs) {
      for (const { route } of endpoints) route.send(JSON.stringify({ type: 'peer-close', sessionId }));
    }
    this.pairs.clear();
  }
  recoveryRequests = 0;
  relayFrames = 0;
  dropBulkRelay = false;
  droppedPackets = 0;
  signalFrames = 0;
  readonly events: string[] = [];
  updatePolicy(changes: Partial<typeof DEFAULT_CHAT_POLICY>) {
    Object.assign(this.policy, changes);
    for (const endpoint of this.endpoints.values()) endpoint.route.send(JSON.stringify({
      type: 'chat-policy', policy: { ...DEFAULT_CHAT_POLICY, ...this.policy },
    }));
  }
  async install(context: BrowserContext) {
    // The desktop harness has no native RTC or crypto worker. Keep encrypted transfers in the browser.
    await context.route('**/src/remoteChat/sessionCipher.ts', route => route.fulfill({
      contentType: 'application/javascript',
      body: "export { createDesktopKeyPair } from './sessionCipher.ts?original'; export const desktopSessionCrypto = {};",
    }));
    await context.route('**/src/nativeRtc/connection.ts*', route => route.fulfill({
      contentType: 'application/javascript',
      body: 'export const createNativeRtcConnection = configuration => new RTCPeerConnection(configuration);',
    }));
    await context.routeWebSocket('**/device-chat', route => this.connect(route));
  }
  connect(route: BrokerRoute) {
    let endpoint: Endpoint;
    route.onClose(() => {
      if (endpoint) this.endpoints.delete(endpoint.device);
      for (const [id, pair] of this.pairs) if (pair.includes(endpoint)) this.pairs.delete(id);
    });
    route.onMessage(raw => {
      if (Buffer.isBuffer(raw) && raw.toString('ascii', 0, 4) === 'CSF1') {
        const { sessionId } = decodeBulkRelay(new Uint8Array(raw).buffer);
        const pair = this.pairs.get(sessionId);
        if (pair?.[0] === endpoint) { this.binaryRecords++; pair[1].route.send(raw); }
        return;
      }
      const data = typeof raw === 'string' ? raw : decodeRelay(new Uint8Array(raw).buffer);
      const frame = JSON.parse(data);
      this.events.push(frame.type);
      if (this.events.length > 100) this.events.shift();
      const send = (target: BrokerRoute, value: object) => target.send(JSON.stringify(value));
      if (frame.type === 'authenticate') {
        const images = this.binaryImages && frame.imageStreamV1 === true && frame.fileBulkV1 === true;
        endpoint = { route, key: frame.publicKey, device: frame.deviceId,
          recovery: frame.attachmentRecovery === true, images };
        this.endpoints.set(endpoint.device, endpoint);
        send(route, { type: 'chat-policy', policy: { ...DEFAULT_CHAT_POLICY, ...this.policy },
          binaryRelay: images, fileBulkV1: images });
        send(route, { type: 'sync-registered', imageStreamV1: images }); return;
      }
      if (frame.type === 'renew-auth') { send(route, { type: 'auth-renewed' }); return; }
      if ((frame.type === 'note-connect' && /^note-[0-9a-f-]{36}-[0-9a-f]{64}$/.test(frame.id))
        || (frame.type === 'workbook-connect' && /^workbook-[0-9a-f-]{36}-[0-9a-f]{64}$/.test(frame.id))
        || (frame.type === 'board-connect' && /^board-[0-9a-f-]{36}-[0-9a-f]{64}$/.test(frame.id))) {
        this.locate(endpoint, frame.id, frame.id);
        return;
      }
      if (frame.type === 'mind-map-connect' && /^mind-map-[0-9a-f]{64}$/.test(frame.id)) {
        this.locate(endpoint, frame.id, frame.id);
        return;
      }
      if (frame.type === 'attachment-connect') {
        const grant = JSON.parse(frame.grant);
        this.attachmentRequests.push(frame.id);
        const resume = () => {
          const source = this.endpoints.get(grant.device);
          if (source?.images && endpoint.images && frame.imageStreamV1 && grant.size) {
            this.imagePair(source, endpoint, frame.id, grant.id, grant.size);
            return;
          }
          if (source && !source.recovery) {
            this.pair(source, { target: endpoint, id: frame.id, fileId: grant.id, candidates: new Set() });
          } else this.locate(endpoint, frame.id, grant.id);
        };
        if (this.holdRequests) this.heldRequests.push({ resume,
          reject: () => send(route, { type: 'attachment-unavailable', id: frame.id }) });
        else resume();
        return;
      }
      if (frame.type === 'attachment-available') {
        const search = this.searches.get(frame.id);
        if (!search?.candidates.delete(endpoint)) return;
        if (frame.available) { this.searches.delete(frame.id); this.pair(endpoint, search); }
        else if (!search.candidates.size) {
          this.searches.delete(frame.id);
          send(search.target.route, { type: 'attachment-unavailable', id: search.id });
        }
        return;
      }
      const pair = this.pairs.get(frame.sessionId);
      if (!pair) return;
      const deliver = () => send(pair[0] === endpoint ? pair[1].route : pair[0].route, frame);
      if (frame.type === 'relay') {
        this.relayFrames++;
        if (this.dropBulkRelay && frame.payload.length > 1024) {
          this.droppedPackets++;
          for (const release of this.delayedSignals.splice(0)) release();
          return;
        }
      }
      if (frame.type === 'signal') {
        this.signalFrames++;
        if (this.imageSessions.includes(frame.sessionId)) return; // Exercise the binary relay deterministically.
        // A fast local WebRTC handshake can otherwise finish before the first bulk relay attempt.
        if (this.dropBulkRelay && !this.droppedPackets) { this.delayedSignals.push(deliver); return; }
      }
      deliver();
      if (frame.type === 'peer-close') this.pairs.delete(frame.sessionId);
    });
  }
  private imagePair(source: Endpoint, target: Endpoint, id: string, fileId: string, imageSize: number) {
    const existing = this.imageSessions.find(key => {
      const pair = this.pairs.get(key);
      return pair?.[0] === source && pair[1] === target;
    });
    const sessionId = existing ?? crypto.randomUUID();
    this.imageSessions.push(sessionId);
    this.pairs.set(sessionId, [source, target]);
    const common = { type: 'attachment-peer', sessionId, id, fileId, imageStreamV1: true, imageSize,
      streamId: crypto.randomUUID(), reused: !!existing,
      expiresAt: Date.now() + 600_000, iceServers: existing ? undefined : [] };
    source.route.send(JSON.stringify({ ...common, desktop: true, publicKey: target.key }));
    target.route.send(JSON.stringify({ ...common, desktop: false, publicKey: source.key }));
  }
  private pair(source: Endpoint, search: Search) {
    const { target, id, fileId } = search;
    const sessionId = crypto.randomUUID(); this.pairs.set(sessionId, [source, target]);
    const common = { type: 'attachment-peer', sessionId, id, fileId,
      expiresAt: Date.now() + 600_000, iceServers: [] };
    source.route.send(JSON.stringify({ ...common, desktop: true, publicKey: target.key }));
    target.route.send(JSON.stringify({ ...common, desktop: false, publicKey: source.key }));
  }
  private locate(target: Endpoint, id: string, fileId: string) {
    this.recoveryRequests++;
    const candidates = new Set([...this.endpoints.values()].filter(endpoint => endpoint !== target));
    if (!candidates.size) {
      target.route.send(JSON.stringify({ type: 'attachment-unavailable', id })); return;
    }
    const query = crypto.randomUUID(); this.searches.set(query, { target, id, fileId, candidates });
    for (const source of candidates) source.route.send(JSON.stringify({ type: 'attachment-locate', id: query, fileId }));
  }
}
