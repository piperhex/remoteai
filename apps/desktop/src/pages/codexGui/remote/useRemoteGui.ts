import { desktopChatConnection } from './desktopChatConnection';
import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ChatTarget } from '../../../../../../shared/remote-chat/useChatTarget';
import { chatStorageId } from '../../../../../../shared/remote-chat/devices';
import { ChatController } from '../../../../../../shared/remote-chat/client/controller';
import { createBrowserHistoryVersions } from '../../../../../../shared/remote-chat/browserHistory';
import { useActiveChatPolicy } from '../../../../../../shared/remote-chat/useActiveChatPolicy';
import { createDesktopSshProfiles } from '../../../api/sshProfiles';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';
import { browserDirectoryStorage } from '../../../../../../shared/chat/directory/storage';

const HISTORY_REFRESH_MS = 15_000;
type GuiTarget = ChatTarget & {
  localAgent?: boolean;
  localConnection?: ConstructorParameters<typeof ChatController>[0];
};

export function useRemoteGui(identity: GuiCloudIdentity, deviceId: string, active: boolean,
  options: boolean | GuiTarget = active) {
  const { selected = active, phone, drafts, localAgent, localConnection, documentChat } =
    typeof options === 'boolean' ? { selected: options } : options;
  const controller = useMemo(() => {
    const target = { localAgent, documentChat };
    const connect = localConnection ?? (events => desktopChatConnection(identity, deviceId, events, target));
    const value = new ChatController(connect,
      undefined, createBrowserHistoryVersions(), { sshProfiles: createDesktopSshProfiles(identity), drafts });
    if (phone) value.setPhone(phone);
    value.documentChat = !!documentChat;
    if (!documentChat) value.directoryStorage = browserDirectoryStorage(
      JSON.stringify([identity.baseUrl, identity.userId]), chatStorageId(deviceId, phone));
    return value;
  }, [identity.baseUrl, identity.userId, deviceId, phone?.deviceId, drafts, localAgent, localConnection, documentChat]);
  useEffect(() => { if (phone) controller.setPhone(phone); }, [controller, phone]);
  controller.deferToolDetails = true;
  controller.pagedTurnReviews = true;
  controller.deferProcessDetails = true;
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  useActiveChatPolicy(active, state.mode);
  // Page navigation pauses polling; only leaving this computer releases its resident history.
  useEffect(() => { controller.setHistoryActive(selected); }, [controller, selected]);
  useEffect(() => { controller.start(); return () => controller.stop(); }, [controller]);
  useEffect(() => {
    if (!active || !state.ready) return;
    const refresh = () => { void controller.refreshSelected(); };
    refresh();
    const timer = setInterval(refresh, HISTORY_REFRESH_MS);
    return () => clearInterval(timer);
  }, [active, state.ready, controller]);
  return { controller, state, foreground: true };
}
