import { useEffect, useMemo } from 'react';
import { invoke } from '../../api/backend';
import { desktopChatConnection } from './remote/desktopChatConnection';
import { remoteSyncHost } from '../../../../../shared/conversation/sync/remote';
import type { SyncHost } from '../../../../../shared/conversation/sync/types';
import type { GuiCloudIdentity, GuiComputer } from '../../../../../shared/conversation/remote/types';
import { transferNativeSync } from '../../remoteChat/syncTransfer';
import { syncHosts, notifySyncHosts } from '../../../../../shared/conversation/sync/downloads';
import { desktopDownloadOwner } from '../../downloads/useDesktopDownloads';

export interface SyncComputerDirectory { identity: GuiCloudIdentity | null; devices: GuiComputer[] }

export function useDesktopSyncHosts(directory?: SyncComputerDirectory) {
  const identity = directory?.identity;
  const devices = JSON.stringify(directory?.devices.filter(device => device.online)
    .map(({ deviceId, name }) => ({ deviceId, name })) ?? []);
  const hosts = useMemo<SyncHost[]>(() => {
    const local: SyncHost = { id: 'local', name: '', nativeLocal: true, transfer: transferNativeSync,
      request: request => invoke('codex_conversation_sync', { request }) };
    const owner = identity ? desktopDownloadOwner(identity) : 'desktop-local';
    if (!identity) return syncHosts(owner, [{ id: local.id, create: () => local }]);
    const online = JSON.parse(devices) as Pick<GuiComputer, 'deviceId' | 'name'>[];
    return syncHosts(owner, [{ id: local.id, create: () => local }, ...online.map(device => ({ id: device.deviceId,
      create: () => remoteSyncHost({ id: device.deviceId, name: device.name, transfer: transferNativeSync,
        connect: events => desktopChatConnection(identity, device.deviceId, events),
      }) }))]);
  }, [identity?.baseUrl, identity?.userId, devices]);
  useEffect(() => { notifySyncHosts(); }, [hosts]);
  return hosts;
}
