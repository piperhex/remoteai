import { invoke } from '../api/backend';
import type { GuiCloudIdentity } from '../../../../shared/conversation/remote/types';
import { object } from '../../../../shared/remote-chat/protocol';
import { GUI_TOOL_OPERATIONS } from '../../../../shared/remote-chat/guiTools';
import { projectDeviceId, PROJECT_UNAVAILABLE } from '../../../../shared/remote-chat/projectComputer';
import { ToolPeer } from './conversationToolClient';
import type { ArchiveEvent } from '../../../../shared/remote-chat/archiveDownload';
import { projectReadOperation, type ProjectToolObserver } from './projectToolUpdates';

const MAX_PEERS = 4;
const CONNECT_MS = 30_000;
const IDLE_MS = 90_000;
const commands = new Set([
  'guiProjects', 'projectDirectories', 'projectFiles', 'projectFileRead', 'projectFileWrite',
  'projectFileBlame', 'projectEntryAction', 'guiTaskReview',
  // Only Git operations registered by this host are eligible. Saved conversation reviews stay on the agent.
  ...Array.from(GUI_TOOL_OPERATIONS).filter(operation => operation.startsWith('guiGit')),
  'guiTerminalList', 'guiTerminalOpen', 'guiTerminalRead',
  'guiTerminalWrite', 'guiTerminalWriteBinary', 'guiTerminalBinaryMode', 'guiTerminalClose', 'guiTerminalResize',
  'guiTerminalLink', 'guiFileAction', 'guiFilePreviewText', 'guiFileApplications', 'downloadOpen', 'fileOpen',
  'fileRead', 'fileClose', 'downloadBrowse', 'guiFilePreviewOpen', 'guiFilePreviewHost', 'guiFilePreviewClose',
  'guiResourceOpen', 'guiResourceLink', 'guiResourceClose',
]);

/** Never proxy a nested relay, another chat, credentials, preferences or arbitrary Tauri invocations. */
export function projectOperation(body: Record<string, unknown>) {
  const input = object(body.input);
  if (!projectDeviceId(body.deviceId) || typeof input.operation !== 'string' || !commands.has(input.operation)) {
    throw new Error(PROJECT_UNAVAILABLE);
  }
  return { deviceId: body.deviceId, input };
}

function identity(expected?: string) {
  return invoke<GuiCloudIdentity>('agent_project_identity', expected ? { expected } : {});
}

export async function receiveProjectOperation(body: Record<string, unknown>) {
  const { deviceId, input } = projectOperation(body);
  const actual = await identity(deviceId);
  const sender = object(body.identity);
  if (actual.userId !== sender.userId || actual.baseUrl !== sender.baseUrl) throw new Error(PROJECT_UNAVAILABLE);
  return input;
}

type Dial = ConstructorParameters<typeof ToolPeer>[1];
type Link = { owner: string; peer: ToolPeer; timeout: ReturnType<typeof setTimeout>; last: number };

/** Each GUI session owns a project link. In-flight edits and terminal input are never replayed on a new link. */
export class ProjectRelay {
  private readonly peers = new Map<string, Link>();
  private readonly owners = new Map<string, object>();

  constructor(private readonly load: () => Promise<Dial>) {}

  private async withPeer<T>(owner: string, deviceId: string,
    run: (peer: ToolPeer, account: GuiCloudIdentity) => Promise<T>) {
    const lease = this.owners.get(owner) ?? {};
    this.owners.set(owner, lease);
    const [account, dial] = await Promise.all([identity(), this.load()]);
    if (this.owners.get(owner) !== lease) throw new Error(PROJECT_UNAVAILABLE);
    const key = JSON.stringify([owner, account.baseUrl, account.userId, deviceId]);
    const link = this.peers.get(key) ?? this.connect({ owner, deviceId, key, account }, dial);
    const { peer } = link;
    try {
      await peer.ready;
      if (!peer.projects) throw new Error('client.localAgent.upgrade');
    } catch (error) {
      this.close(key, link);
      throw error;
    }
    clearTimeout(link.timeout);
    if (this.peers.get(key) !== link) throw new Error(PROJECT_UNAVAILABLE);
    peer.users++;
    try {
      return await run(peer, account);
    } finally {
      if (--peer.users === 0 && this.peers.get(key) === link) {
        link.last = Date.now();
        link.timeout = setTimeout(() => this.close(key, link), IDLE_MS);
      }
    }
  }

  async forward(owner: string, body: Record<string, unknown>) {
    const { deviceId, input } = projectOperation(body);
    return this.withPeer(owner, deviceId, (peer, identity) => peer.connection.request('request',
      { operation: 'agentProjectUi', deviceId, identity, input }));
  }

  /** Keep a single authenticated project connection leased for the lifetime of the watch. */
  watchTool(owner: string, ...[body, receive, unavailable]: Parameters<ProjectToolObserver>) {
    const { deviceId, input } = projectOperation(body);
    if (!projectReadOperation(input.operation)) throw new Error(PROJECT_UNAVAILABLE);
    let active = true;
    let detach: (() => void) | undefined;
    const close = () => {
      if (!active) return;
      active = false;
      detach?.();
    };
    const failed = () => {
      if (!active) return;
      close();
      unavailable();
    };
    void this.withPeer(owner, deviceId, async (peer, identity) => {
      if (!active) return;
      if (!peer.projectWatches) { unavailable('legacy'); return; }
      await new Promise<void>(resolve => {
        const stop = peer.updates.watch({ operation: 'agentProjectUi', deviceId, identity, input },
          data => { if (active) receive(data); }, failed, failed);
        detach = () => { stop(); resolve(); };
        if (!active) detach();
      });
    }).catch(failed);
    return close;
  }

  /** A progress subscription can only reuse the authenticated link that opened the archive. */
  watchArchive(owner: string, body: Record<string, unknown>, receive: (value: ArchiveEvent) => void,
    unavailable: () => void) {
    const input = object(body.input);
    if (!projectDeviceId(body.deviceId) || input.operation !== 'guiArchiveProgress') {
      throw new Error(PROJECT_UNAVAILABLE);
    }
    const lease = this.owners.get(owner);
    let active = true;
    let detach: (() => void) | undefined;
    void identity().then(account => {
      if (!active) return;
      if (!lease || lease !== this.owners.get(owner)) throw new Error(PROJECT_UNAVAILABLE);
      const key = JSON.stringify([owner, account.baseUrl, account.userId, body.deviceId]);
      const link = this.peers.get(key);
      if (!link?.peer.projects) throw new Error(PROJECT_UNAVAILABLE);
      clearTimeout(link.timeout);
      link.peer.users++;
      const stop = link.peer.updates.watch<ArchiveEvent>({ operation: 'guiArchiveProgress',
        transferId: input.transferId, preparationId: input.preparationId }, receive, unavailable, unavailable);
      detach = () => {
        stop();
        if (--link.peer.users === 0 && this.peers.get(key) === link) {
          link.last = Date.now();
          link.timeout = setTimeout(() => this.close(key, link), IDLE_MS);
        }
      };
    }).catch(() => { if (active) unavailable(); });
    return () => { active = false; detach?.(); };
  }

  private connect({ owner, deviceId, account, key }: {
    owner: string; deviceId: string; account: GuiCloudIdentity; key: string;
  }, dial: Dial) {
    const owned = [...this.peers].filter(([, entry]) => entry.owner === owner);
    if (owned.length >= MAX_PEERS) {
      const oldest = owned.filter(([, entry]) => !entry.peer.users && entry.last)
        .sort(([, a], [, b]) => a.last - b.last)[0];
      if (!oldest) throw new Error('client.remoteCommand.busy');
      this.close(...oldest);
    }
    const close = () => this.close(key, link);
    const peer = new ToolPeer({ deviceId, identity: account }, dial, () => queueMicrotask(close));
    const link: Link = { owner, peer, timeout: setTimeout(close, CONNECT_MS), last: 0 };
    this.peers.set(key, link);
    return link;
  }

  private close(key: string, link: Link) {
    if (this.peers.get(key) !== link) return;
    this.peers.delete(key);
    clearTimeout(link.timeout);
    link.peer.close();
  }

  release(owner?: string) {
    if (owner === undefined) this.owners.clear(); else this.owners.delete(owner);
    for (const [key, link] of this.peers) if (owner === undefined || link.owner === owner) this.close(key, link);
  }
}
