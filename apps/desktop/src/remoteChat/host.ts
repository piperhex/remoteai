import { guiApi } from '../../../../shared/conversation/api';
import type { GuiEvent } from '../../../../shared/conversation/types';
import { CHAT_POLICY_MESSAGE, setChatPolicy } from '../../../../shared/remote-chat/policy';
import { createDesktopKeyPair, desktopSessionCrypto } from './sessionCipher';
import { ChatLink } from '../../../../shared/remote-chat/link';
import { ConnectionAttempts } from '../../../../shared/remote-chat/connectionAttempts';
import { createDesktopPeer } from './peer';
import { loadDesktopPaths } from './p2pSettings';
import { createDesktopNativePath } from './nativePath';
import { createDesktopPacketCompression } from './packetCompression';
import { parseMessage, type ConnectionMode, type IceServer, type Signal }
  from '../../../../shared/remote-chat/protocol';
import { ChatOperations } from './operations';
import { ToolUpdateHost } from './toolUpdates';
import { DesktopUpdateHost } from '../remoteDesktop/hostUpdates';
import { desktopProjectRelay } from './desktopProjectRelay';
import { guiComposer } from '../pages/codexGui/composerBridge';
import { COMPOSER_EVENT } from '../../../../shared/remote-chat/composer';
import { SIDEBAR_EVENT } from '../../../../shared/remote-chat/sidebar';
import { guiSidebar } from '../pages/codexGui/sidebarBridge';
import { chatDirectory } from './directory';
import { DIRECTORY_EVENT } from '../../../../shared/chat/directory/protocol';
import { EventStream } from './eventStream';
import { remoteQueue } from './queue';
import { QUEUE_EVENT } from '../../../../shared/remote-chat/queue';
import { GUI_ACCOUNTS_EVENT, GUI_ACCOUNT_SELECTION_EVENT } from '../../../../shared/remote-chat/guiAccounts';
import { subscribeGuiEvent } from '../../../../shared/conversation/webEvents';
import { acknowledgedMessages } from './acknowledgedMessages';
import { guiAccountBalances } from './guiAccountBalances';
import { NativeChatTransport, type HostTransportEvent } from './nativeTransport';
import { connectionDetails } from './connectionDetails';
import { RelayQuota } from '../../../../shared/remote-chat/relayUsage';
import { BulkSource } from './bulkSource';
import { BULK_OPERATION } from '../../../../shared/remote-chat/bulkControl';
import { AssistanceHostAccess } from '../remoteAssistance/hostAccess';
import { assistanceStore } from '../remoteAssistance/store';
import { FileRelay } from '../../../../shared/remote-chat/fileRelay';
import { NativeFileSocket } from './fileSocket';
import { isConversationToolsHandshake } from './conversationToolProtocol';

async function requestTablet(request: unknown, validUntil: () => number) {
  const { tabletHost } = await import('../remoteDesktop/tabletHost');
  return tabletHost.request(request, validUntil);
}

export class ChatHost {
  private readonly assistance = new AssistanceHostAccess(id => this.drop(id));
  private quota = new RelayQuota();
  private readonly transport: NativeChatTransport;
  private generation = 0;
  private incoming = Promise.resolve();
  private pendingIncoming = 0;
  private readonly leases = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly links = new Map<string, ChatLink>();
  private readonly toolUpdates = new Map<string, ToolUpdateHost | DesktopUpdateHost>();
  // Link lifetime scopes this opt-out, even if a later GUI session reuses the same session ID.
  private readonly conversationToolLinks = new WeakSet<ChatLink>();
  private readonly bulkSources = new Map<string, BulkSource>();
  private readonly fileRelays = new Map<string, FileRelay>();
  private readonly connectedSessions = new Set<string>();
  private operations = new ChatOperations(undefined, desktopProjectRelay());
  private stream = new EventStream((event) => this.broadcast(event));
  private unsubscribe?: () => void;
  private unsubscribeAccounts?: () => void;
  private readonly unsubscribeComposer: () => void;
  private readonly unsubscribeSidebar: () => void;
  private readonly unsubscribeDirectory: () => void;
  private readonly unsubscribeQueue: () => void;
  private readonly unsubscribeMessages: () => void;
  private readonly unsubscribeBalances: () => void;
  private closed = false;
  private diagnosticsEnabled = false;
  private bulkRelayAvailable = false;

  constructor(private readonly onConnectionChange: (connected: boolean) => void) {
    this.unsubscribeDirectory = chatDirectory.subscribe(event => this.broadcast(event));
    this.transport = new NativeChatTransport((event) => this.transportEvent(event));
    this.unsubscribeBalances = guiAccountBalances.subscribe(() => {
      this.broadcast({ method: GUI_ACCOUNTS_EVENT, params: {} });
    });
    this.unsubscribeMessages = acknowledgedMessages.subscribe((event) => {
      this.stream.receive(this.operations.prepareEvent(event));
    }, () => this.links.size > 0);
    this.unsubscribeQueue = remoteQueue.subscribe((snapshot) => {
      this.broadcast({ method: QUEUE_EVENT, params: snapshot });
    });
    this.unsubscribeComposer = guiComposer.subscribe((snapshot) => {
      this.broadcast({ method: COMPOSER_EVENT, params: snapshot });
    });
    this.unsubscribeSidebar = guiSidebar.subscribe((snapshot) => {
      this.broadcast({ method: SIDEBAR_EVENT, params: snapshot });
    });
    void subscribeGuiEvent('codex-gui-account-changed', () => {
      this.broadcast({ method: GUI_ACCOUNT_SELECTION_EVENT, params: {} });
      this.broadcast({ method: GUI_ACCOUNTS_EVENT, params: {} });
    }).then((unsubscribe) => {
      if (this.closed) unsubscribe();
      else this.unsubscribeAccounts = unsubscribe;
    }).catch(() => this.close());
    void guiApi.subscribe((event) => {
      guiSidebar.receive(event); this.stream.receive(this.operations.prepareEvent(event));
    }, true).then((unsubscribe) => {
      if (this.closed) unsubscribe();
      else this.unsubscribe = unsubscribe;
    }).catch(() => this.close());
  }

  private transportEvent(event: HostTransportEvent) {
    if (this.closed) return;
    this.generation = event.generation;
    if (event.type === 'keyring-required') { this.drop(event.sessionId, 'host-keyring'); return; }
    if (event.type === 'bulk') {
      this.links.get(event.sessionId)?.bulk?.receive(event.bytes, 'relay'); return;
    }
    if (event.type === 'reset') { this.resetSessions(); return; }
    if (event.type === 'disconnected') {
      this.diagnosticsEnabled = false;
      for (const link of this.links.values()) link.setRelayAvailable(false);
    }
    if (event.type === 'message') {
      if (this.pendingIncoming >= 256) { this.transport.reconnect(true); return; }
      this.pendingIncoming++;
      this.incoming = this.incoming.then(async () => {
        if (!this.closed && this.generation === event.generation) await this.receive(event.data);
      }).catch(() => {
        if (!this.closed && this.generation === event.generation) this.transport.reconnect(true);
      }).finally(() => { this.pendingIncoming--; });
    }
  }

  private resetSessions() {
    this.assistance.reset();
    for (const updates of this.toolUpdates.values()) updates.close();
    this.toolUpdates.clear();
    for (const source of this.bulkSources.values()) source.close();
    this.bulkSources.clear();
    for (const relay of this.fileRelays.values()) relay.close();
    this.fileRelays.clear();
    connectionDetails.reset();
    this.quota = new RelayQuota();
    const links = [...this.links.values()];
    this.links.clear();
    this.connectedSessions.clear();
    for (const lease of this.leases.values()) clearTimeout(lease);
    this.leases.clear();
    for (const link of links) link.close();
    this.stream.close();
    this.stream = new EventStream((event) => this.broadcast(event));
    this.operations.release();
    this.operations = new ChatOperations(undefined, desktopProjectRelay());
    this.onConnectionChange(false);
  }

  private lease(sessionId: string, expiresAt: unknown) {
    if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt)) throw new Error('Invalid lease');
    this.links.get(sessionId)?.renew(expiresAt);
    clearTimeout(this.leases.get(sessionId));
    this.leases.set(sessionId, setTimeout(() => this.drop(sessionId), Math.max(0, expiresAt - Date.now())));
  }
  private broadcast(event: { method: string; params: object }) {
    for (const [id, link] of this.links) {
      if (this.conversationToolLinks.has(link) || this.assistance.restricted(id)) continue;
      const directory = this.operations.directorySessions.get(id);
      if (directory && event.method === SIDEBAR_EVENT) continue;
      if (event.method === DIRECTORY_EVENT && !directory?.has(
        (event.params as { checkpoint: { stream: string } }).checkpoint.stream)) continue;
      // Queue/composer/sidebar messages use their own schemas and are always lightweight.
      const conversation = /^(item|turn|thread)\//.test(event.method);
      let visible = conversation ? this.operations.views.event(id, event as GuiEvent) : event;
      if (event.method === 'cliGui/changed') {
        const change = event.params as import('../../../../shared/cli-gui/types').CliChange;
        const streams = this.operations.cliDirectorySessions.get(id);
        const changes = (change.changes ?? [change]).filter(item => !item.batch || streams?.has(item.batch.checkpoint.stream));
        visible = directory ? changes.length ? { ...event, params: { changes } } : undefined : { ...event, params: {} };
      }
      if (visible) {
        void link.send({ kind: 'event', event: visible }).catch(() => link.close());
      }
    }
  }

  private send(message: object) {
    this.transport.send(message);
  }

  private endSession(sessionId: string, reason?: 'host-keyring') {
    try { this.transport.forgetSession(sessionId, reason); }
    catch { /* Local teardown must finish even if the closing socket cannot notify the coordinator. */ }
  }

  private async receive(data: string) {
    const message = parseMessage(data);
    if (message.type === 'registered' || message.type === 'assistance-changed') {
      assistanceStore.invalidate();
      return;
    }
    if (message.type === CHAT_POLICY_MESSAGE) {
      this.bulkRelayAvailable = message.fileBulkV1 === true;
      this.diagnosticsEnabled = message.connectionDiagnostics === 1;
      setChatPolicy(message.policy); return;
    }
    if (message.type === 'desktop-ice' && Array.isArray(message.desktopIceServers)) {
      for (const id of this.links.keys()) {
        this.operations.desktop.register(id, message.desktopIceServers as IceServer[]);
      }
      return;
    }
    if (this.quota.receive(message)) {
      connectionDetails.quota(this.quota.usage, this.quota.blocked);
      for (const link of this.links.values()) link.setRelayQuotaBlocked(this.quota.blocked);
      return;
    }
    const sessionId = message.sessionId;
    if (typeof sessionId !== 'string') return;
    if (message.type === 'relay-traffic') { connectionDetails.traffic(sessionId, message); return; }
    if (message.type === 'peer-open') { await this.open(sessionId, message); return; }
    const link = this.links.get(sessionId);
    if (!link) return;
    if (message.type === 'resumed' || message.type === 'file-relay-reset') {
      this.fileRelays.get(sessionId)?.configure(message.fileRelay);
    }
    if (message.type === 'resumed') {
      this.lease(sessionId, message.expiresAt);
      if (Array.isArray(message.desktopIceServers)) {
        this.operations.desktop.register(sessionId, message.desktopIceServers as IceServer[], Number(message.expiresAt));
      }
      if (message.renewed !== true) link.setRelayAvailable(true);
    }
    if (message.type === 'peer-offline') link.setRelayAvailable(false);
    if (message.type === 'signal') await link.acceptSignal(message.payload as Signal);
    if (message.type === 'relay' && typeof message.payload === 'string') link.receive(message.payload);
    if (message.type === 'relay-ready') link.enableRelay();
    if (message.type === 'peer-close') this.drop(sessionId);
  }

  private async open(sessionId: string, message: Record<string, unknown>) {
    // The authenticated coordinator applies the configured limit before sending peer-open.
    if (this.links.has(sessionId)) return;
    if (!this.assistance.admit(sessionId, message.assistanceId)) { this.endSession(sessionId); return; }
    const restricted = this.assistance.restricted(sessionId);
    this.operations.desktop.register(sessionId, (message.desktopIceServers ?? message.iceServers) as IceServer[],
      typeof message.expiresAt === 'number' ? message.expiresAt : undefined,
      !restricted && message.transportVersion === 2 ? requestTablet : undefined);
    const generation = this.generation;
    const [keys, directPaths] = await Promise.all([
      createDesktopKeyPair(), restricted ? undefined : loadDesktopPaths(),
    ]);
    if (this.closed || generation !== this.generation || restricted !== this.assistance.restricted(sessionId)) {
      keys.secret.fill(0); return;
    }
    const fileRelay = new FileRelay({ sessionId,
      createSocket: () => new NativeFileSocket(),
      record: bytes => this.links.get(sessionId)?.bulk?.receive(bytes, 'relay'),
      changed: () => this.links.get(sessionId)?.bulk?.relayChanged(), quota: data => { void this.receive(data); },
      fallback: { available: () => this.bulkRelayAvailable && this.transport.ready,
        send: bytes => this.transport.sendBulk(sessionId, [bytes]),
        sendBatch: records => this.transport.sendBulk(sessionId, records) },
    });
    const attempts = new ConnectionAttempts();
    // Only the authenticated coordinator may grant a stable terminal namespace.
    const terminalOwner = typeof message.terminalOwner === 'string' ? message.terminalOwner : sessionId;
    const link = new ChatLink({
      attempts,
      ...desktopSessionCrypto,
      startOnRelay: true,
      binaryBulk: true,
      createPacketCompression: createDesktopPacketCompression,
      bulkRelay: fileRelay,
      sessionId, desktop: true, secret: keys.secret, publicKey: String(message.publicKey),
      transportVersion: Number(message.transportVersion),
      diagnosticsEnabled: () => this.diagnosticsEnabled,
      iceServers: message.iceServers as IceServer[],
      createPeer: createDesktopPeer,
      directPaths,
      createNativePath: createDesktopNativePath,
      nativeTraversal: message.nativeTraversal as import('../../../../shared/remote-chat/nativePath').NativeTraversalConfig,
      signal: (frame) => this.send(frame), relayBuffered: () => this.transport.bufferedAmount,
      mode: (mode) => this.updateConnection(sessionId, mode),
      error: () => this.drop(sessionId),
      message: (request) => {
        if (request.kind !== 'request' || this.closed || this.links.get(sessionId) !== link) return;
        const updates = this.toolUpdates.get(sessionId);
        const denied = this.assistance.denied(sessionId, request,
          updates instanceof DesktopUpdateHost ? updates.owns : undefined);
        if (denied) { void link.send(denied).catch(() => link.close()); return; }
        if (request.method === 'connect' && isConversationToolsHandshake(request.body)) {
          this.conversationToolLinks.add(link);
        }
        const watched = updates?.handle(request);
        if (watched) { void link.send(watched).catch(() => link.close()); return; }
        const bulk = request.method === 'request'
          && (request.body as { operation?: string })?.operation === BULK_OPERATION;
        const response = bulk ? this.bulkSources.get(sessionId)!.execute(request)
          : this.operations.execute(request, link.connectionMode, sessionId, terminalOwner);
        void response.then((response) => {
          // A history response may include buffered fragments. Deliver those first to avoid replaying them afterward.
          this.stream.flush();
          return link.send(response);
        }).catch(() => link.close());
      },
    });
    keys.secret.fill(0);
    this.links.set(sessionId, link);
    if (restricted) {
      this.toolUpdates.set(sessionId, new DesktopUpdateHost(
        body => this.operations.desktop.request(body, sessionId),
        event => link.send({ kind: 'event', event }),
      ));
    } else {
      this.toolUpdates.set(sessionId, new ToolUpdateHost(
        (body, official) => this.operations.readSubscription(body, link.connectionMode, sessionId, terminalOwner, official),
        event => link.send({ kind: 'event', event }),
        (...args) => this.operations.watchProjectArchive(sessionId, ...args),
        (...args) => this.operations.watchProjectTool(sessionId, ...args),
      ));
    }
    this.fileRelays.set(sessionId, fileRelay); fileRelay.configure(message.fileRelay);
    this.operations.attachMappingStreams(sessionId, link);
    this.bulkSources.set(sessionId, new BulkSource(link, sessionId));
    if (message.transportVersion === 2 && typeof message.resumeToken === 'string') {
      this.lease(sessionId, message.expiresAt);
    }
    this.operations.desktop.diagnose(sessionId, link.reportDiagnostic);
    this.operations.desktop.nativeMedia(sessionId, id => link.openNativeMedia(id));
    connectionDetails.open(sessionId, message.clientInfo, attempts);
    if (this.quota.blocked) link.setRelayQuotaBlocked(true);
    this.send({ type: 'signal', sessionId, payload: { kind: 'key', key: keys.publicKey } });
    // The viewer must receive the signed key before the first encrypted relay probe.
    if (message.transportVersion === 2) link.enableRelay();
  }

  private updateConnection(sessionId: string, mode: ConnectionMode) {
    if (this.closed || !this.links.has(sessionId)) return;
    connectionDetails.update(sessionId, { mode });
    if (mode === 'direct' || mode === 'relay') this.connectedSessions.add(sessionId);
    else this.connectedSessions.delete(sessionId);
    this.onConnectionChange(this.connectedSessions.size > 0);
    if (mode === 'offline') this.drop(sessionId);
  }

  private drop(sessionId: string, reason?: 'host-keyring') {
    this.toolUpdates.get(sessionId)?.close(); this.toolUpdates.delete(sessionId);
    this.assistance.release(sessionId);
    this.bulkSources.get(sessionId)?.close(); this.bulkSources.delete(sessionId);
    this.fileRelays.get(sessionId)?.close(); this.fileRelays.delete(sessionId);
    this.operations.release(sessionId);
    connectionDetails.remove(sessionId);
    const link = this.links.get(sessionId);
    this.links.delete(sessionId);
    clearTimeout(this.leases.get(sessionId));
    this.leases.delete(sessionId);
    this.connectedSessions.delete(sessionId);
    this.onConnectionChange(this.connectedSessions.size > 0);
    link?.close();
    if (!this.closed) this.endSession(sessionId, reason);
  }

  close() {
    if (this.closed) return;
    for (const updates of this.toolUpdates.values()) updates.close();
    this.toolUpdates.clear();
    this.assistance.close();
    for (const sessionId of this.links.keys()) this.endSession(sessionId);
    this.closed = true;
    for (const source of this.bulkSources.values()) source.close();
    this.bulkSources.clear();
    connectionDetails.reset();
    for (const lease of this.leases.values()) clearTimeout(lease);
    this.leases.clear();
    this.connectedSessions.clear();
    this.onConnectionChange(false);
    this.unsubscribe?.();
    this.unsubscribeAccounts?.();
    this.unsubscribeComposer();
    this.unsubscribeSidebar();
    this.unsubscribeDirectory();
    this.unsubscribeQueue();
    this.unsubscribeMessages();
    this.unsubscribeBalances();
    this.stream.close();
    this.operations.release();
    for (const link of this.links.values()) link.close();
    this.links.clear();
    this.transport.close();
    for (const relay of this.fileRelays.values()) relay.close();
    this.fileRelays.clear();
  }
}
