import { uiText } from '../../../../../shared/localization/uiText';
import { invoke } from '../../api/backend';
import type { RequestSpeed } from '../../../../../shared/remote-chat/composer';
import { listenGuiEvent } from '../../../../../shared/conversation/backendEvents';

type Scope = string | null;
type Listener = (speed: RequestSpeed, threadId: Scope, available: boolean) => void;
export interface GuiRequestSettings {
  threadId?: Scope; speed?: RequestSpeed; fastModeEnabled: boolean; fastModeAvailable: boolean;
}
export interface RequestSpeedSource {
  read(threadId?: Scope): Promise<RequestSpeed>;
  set(speed: RequestSpeed, threadId?: Scope): Promise<RequestSpeed>;
  subscribe(listener: Listener, threadId?: Scope): () => void;
}

/** A slow read or write serializes only subsequent operations for the same conversation. */
export class RequestSpeedBridge implements RequestSpeedSource {
  private pending = new Map<Scope, Promise<RequestSpeed>>();
  private listeners = new Map<Listener, Scope | undefined>();
  private stopWatching?: () => void;

  subscribe(listener: Listener, threadId?: Scope) {
    this.listeners.set(listener, threadId);
    if (this.listeners.size === 1) this.watch();
    return () => {
      this.listeners.delete(listener);
      if (!this.listeners.size) { this.stopWatching?.(); this.stopWatching = undefined; }
    };
  }

  private watch() {
    let stopped = false;
    const refresh = (id: Scope) => {
      const read = () => {
        if (!stopped) void this.read(id).catch(() => { /* Keep the confirmed speed on transient errors. */ });
      };
      const pending = this.pending.get(id);
      if (pending) void pending.then(read, read);
      else read();
    };
    const refreshVisible = () => {
      for (const id of new Set(this.listeners.values())) if (id !== undefined) refresh(id);
    };
    const settings = listenGuiEvent<GuiRequestSettings>('codex-gui-request-settings-changed', event => {
      const id = event.threadId ?? null;
      if ([...this.listeners.values()].some(scope => scope === undefined || scope === id)) refresh(id);
    }, { restored: refreshVisible });
    // Provider and account changes can affect availability without writing a speed preference.
    const sources = ['accounts-changed', 'providers-changed'].map(name => listenGuiEvent(name, refreshVisible));
    this.stopWatching = () => { stopped = true; settings(); sources.forEach(stop => stop()); };
  }

  private request(threadId: Scope, operation: () => Promise<GuiRequestSettings>) {
    const previous = this.pending.get(threadId) ?? Promise.resolve();
    const result = previous.catch(() => undefined).then(operation).then(status => {
      if ((status.threadId ?? null) !== threadId) {
        throw new Error(uiText('client.composer.updateTheDesktopAppBeforeChangingTheSpeedMode'));
      }
      const speed = status.speed ?? (status.fastModeEnabled ? 'fast' : 'normal');
      for (const [listener, scope] of this.listeners) {
        if (scope === undefined || scope === threadId) listener(speed, threadId, status.fastModeAvailable);
      }
      return speed;
    });
    this.pending.set(threadId, result);
    const clear = () => { if (this.pending.get(threadId) === result) this.pending.delete(threadId); };
    void result.then(clear, clear);
    return result;
  }

  read(threadId: Scope = null) {
    return this.pending.get(threadId) ?? this.request(threadId,
      () => invoke<GuiRequestSettings>('codex_gui_request_settings', { threadId }));
  }

  set(speed: RequestSpeed, threadId: Scope = null) {
    return this.request(threadId, async () => {
      try {
        return await invoke<GuiRequestSettings>('codex_gui_set_request_speed', { speed, threadId });
      } catch {
        throw new Error(uiText('client.conversation.couldNotChangeTheSpeedModeCheckThatTheDesktop'));
      }
    });
  }
}

export const guiRequestSpeed = new RequestSpeedBridge();
