import type { GuiCloudIdentity, GuiDeviceDirectory } from '../../../../shared/conversation/remote/types';
import { object } from '../../../../shared/remote-chat/protocol';
import type { ChatConnection, ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import {
  TABLET_RECEIVER, sameTabletMode, tabletCapabilities, tabletErrorKey, tabletMode, tabletPolicies,
  tabletTargets, type TabletCapabilities, type TabletSelection, type TabletStatus, type TabletStream,
} from '../../../../shared/remote-desktop/tablet';

type Connection = Pick<ChatConnection, 'authenticatedUntil' | 'start' | 'stop' | 'request'>;
interface Runtime {
  directory(): Promise<GuiDeviceDirectory>;
  connect(identity: GuiCloudIdentity, id: string, events: ConnectionEvents): Connection;
  media<T>(request: object): Promise<T>;
}
type Active = {
  selection: TabletSelection; name: string; channel?: Connection; stream?: TabletStream;
  status: TabletStatus; timer?: ReturnType<typeof setTimeout>;
  toolsVisible?: boolean; changingTools?: boolean;
};
type DisplayReply = { id: string; toolsVisible?: boolean };
const error = (name: Parameters<typeof tabletErrorKey>[0]) => new Error(tabletErrorKey(name));
function authorized(until: number) {
  if (!Number.isSafeInteger(until) || until <= Date.now()) throw error('denied');
}

function within<T>(work: Promise<T>, ms: number) {
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(error('notReady')), ms); });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

/** A tablet only answers probes and invitations on its own authenticated installation ID.
 * The selected host owns the display and the secret, even when driven from a desktop browser. */
export class TabletController {
  private active?: Active;
  private owner?: GuiCloudIdentity;
  private revision = 0;
  private last: TabletStatus = { state: 'ended' };
  constructor(private readonly runtime: Runtime) {}

  /** Signing out or changing servers invalidates even a pending directory lookup or mode probe. */
  setAccount(identity: GuiCloudIdentity | null) {
    if (identity?.baseUrl === this.owner?.baseUrl && identity?.userId === this.owner?.userId) return;
    ++this.revision;
    this.owner = identity ?? undefined;
    this.last = { state: 'ended' };
    void this.finish();
  }

  async request(input: unknown, validUntil = () => Number.MAX_SAFE_INTEGER): Promise<unknown> {
    authorized(validUntil());
    const { owner, revision } = this;
    if (!owner) throw error('denied');
    const body = object(input);
    const { action, deviceId } = body;
    if (action === 'overview') return this.active?.status ?? this.last;
    if (typeof deviceId !== 'string' || !deviceId) throw error('invalid');
    if (action === 'tools') return this.setToolsVisible(deviceId, body.visible, validUntil);
    if (action === 'disconnect' || action === 'refresh') {
      const current = this.active;
      if (current?.selection.deviceId !== deviceId) throw error('ended');
      if (action === 'disconnect') return this.finish(current);
      const { status, stream, channel } = current;
      if (!stream || !channel || status.state !== 'connected' || status.route !== 'usb'
        || !status.canRefresh || status.mode?.fps !== 144) throw error('refreshFailed');
      authorized(channel.authenticatedUntil);
      return this.runtime.media<void>({ action: 'refresh', id: stream.id });
    }
    if (action !== 'connect' && action !== 'inspect') throw error('invalid');
    if (this.active) throw error('busy');
    const { identity, phones } = await this.runtime.directory();
    authorized(validUntil());
    if (revision !== this.revision || !identity || identity.userId !== owner.userId
      || identity.baseUrl !== owner.baseUrl) throw error('denied');
    const target = tabletTargets(phones ?? []).find(phone => phone.deviceId === deviceId);
    if (!target) throw error('noTablet');
    if (this.active) throw error('busy');
    if (action === 'inspect') {
      const { channel, capabilities } = await this.open(identity, deviceId);
      channel.stop();
      if (revision !== this.revision) throw error('denied');
      authorized(validUntil());
      return capabilities;
    }
    const mode = tabletMode(body.mode);
    const policy = tabletPolicies.find(option => option.key === body.policy)?.key;
    if (!policy) throw error('invalid');
    return this.start(identity, { deviceId, policy, mode }, target.name, validUntil);
  }

  private async open(identity: GuiCloudIdentity, deviceId: string, active?: Active) {
    let channel!: Connection;
    const ready = new Promise<void>((resolve, reject) => {
      channel = this.runtime.connect(identity, deviceId, {
        mode: () => {}, ready: resolve,
        error: () => reject(error('notReady')),
        event: event => {
          const data = event as { method?: string; id?: string; error?: string };
          if (active && data?.method === TABLET_RECEIVER && data.id && data.id === active.stream?.id) {
            void this.finish(active, data.error);
          }
        },
      });
      if (active) active.channel = channel;
      channel.start();
    });
    const inspect = async (): Promise<TabletCapabilities> => {
      await ready;
      authorized(channel.authenticatedUntil);
      const result = await channel.request('request', { operation: TABLET_RECEIVER, action: 'inspect', deviceId });
      return tabletCapabilities(result);
    };
    try {
      const capabilities = await within(inspect(), 12_000);
      return { channel, capabilities };
    } catch (cause) {
      channel?.stop();
      if (tabletErrorKey(cause) === 'client.tabletDisplay.unsupported') throw error('notReady');
      throw cause;
    }
  }

  private async start(identity: GuiCloudIdentity, selection: TabletSelection, name: string, validUntil: () => number) {
    const { deviceId, policy, mode } = selection;
    const active: Active = { selection, name, status: { ...selection, name, state: 'connecting' } };
    this.active = active;
    try {
      const { channel, capabilities } = await this.open(identity, deviceId, active);
      if (this.active !== active) throw error('ended');
      if (!capabilities.modes.some(candidate => sameTabletMode(mode, candidate))) throw error('modeError');
      if (name === capabilities.model && capabilities.displayName) active.name = capabilities.displayName;
      const expiresAt = channel.authenticatedUntil;
      authorized(Math.min(validUntil(), expiresAt));
      const stream = await this.runtime.media<TabletStream>({
        action: 'start', model: capabilities.model, mode, policy, expiresAt,
      });
      active.stream = stream;
      if (this.active !== active) {
        await this.runtime.media({ action: 'end', id: stream.id });
        throw error('ended');
      }
      authorized(Math.min(validUntil(), channel.authenticatedUntil));
      const accepted = await within(channel.request<DisplayReply>('request', {
        operation: TABLET_RECEIVER, action: 'display', deviceId, stream, mode,
      }), 10_000);
      if (accepted?.id !== stream.id || this.active !== active) throw error('ended');
      if (typeof accepted.toolsVisible === 'boolean') active.toolsVisible = accepted.toolsVisible;
      authorized(Math.min(validUntil(), channel.authenticatedUntil));
      await this.update(active);
      if (this.active !== active) throw error(this.last.error || 'ended');
      return active.status;
    } catch (cause) {
      await this.finish(active, tabletErrorKey(cause));
      throw cause;
    }
  }

  private async setToolsVisible(deviceId: string, visible: unknown, validUntil: () => number) {
    if (typeof visible !== 'boolean') throw error('invalid');
    const active = this.active;
    if (!active || active.selection.deviceId !== deviceId) throw error('ended');
    const { channel, stream, status } = active;
    if (!channel || !stream || status.state !== 'connected' || active.toolsVisible === undefined
      || active.changingTools) throw error('notReady');
    authorized(channel.authenticatedUntil);
    active.changingTools = true;
    try {
      const result = await within(channel.request<DisplayReply>('request', {
        operation: TABLET_RECEIVER, action: 'tools', deviceId, id: stream.id, visible,
      }), 5000);
      if (this.active !== active) throw error('ended');
      if (result?.id !== stream.id || result.toolsVisible !== visible) throw error('notReady');
      active.toolsVisible = visible;
      active.status = { ...active.status, toolsVisible: visible };
      authorized(Math.min(validUntil(), channel.authenticatedUntil));
      return active.status;
    } finally { active.changingTools = false; }
  }

  private async update(active: Active) {
    const { stream, channel, name, selection } = active;
    if (this.active !== active || !stream || !channel) return;
    try {
      const expiresAt = channel.authenticatedUntil;
      authorized(expiresAt);
      const status = await this.runtime.media<TabletStatus>({ action: 'status', id: stream.id, expiresAt });
      if (this.active !== active) return;
      if (status.state === 'ended') return this.finish(active, status.error);
      active.status = { ...selection, name, ...status, mode: status.mode ?? selection.mode,
        toolsVisible: active.toolsVisible };
      active.timer = setTimeout(() => void this.update(active), 1500);
    } catch (cause) { await this.finish(active, tabletErrorKey(cause)); }
  }

  async finish(active = this.active, reason?: string | null) {
    if (!active || this.active !== active) return;
    this.active = undefined;
    clearTimeout(active.timer);
    this.last = { state: 'ended', error: reason ? tabletErrorKey(reason) : undefined };
    const { channel, stream } = active;
    if (stream) {
      const notify = Promise.resolve().then(() => channel?.request('request', {
        operation: TABLET_RECEIVER, action: 'end', deviceId: active.selection.deviceId, id: stream.id,
      }));
      const [ended] = await Promise.allSettled([
        Promise.resolve().then(() => this.runtime.media({ action: 'end', id: stream.id })),
        within(notify, 1200),
      ]);
      if (ended.status === 'rejected' && !this.active && !this.last.error && this.owner) {
        this.last = { state: 'ended', error: tabletErrorKey(ended.reason) };
      }
    }
    channel?.stop();
  }
}
