import { useCallback, useMemo } from 'react';
import type { GuiCloudIdentity, GuiComputerNavigation } from '../../../../shared/conversation/remote/types';
import { localDesktopClipboard } from '../../../../shared/remote-desktop/local/localClipboard';
import { RemoteDesktopPage } from '../../../../shared/remote-desktop/views/RemoteDesktopPage';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { desktopChatConnection } from './codexGui/remote/desktopChatConnection';
import { desktopDeviceActions } from '../remoteDesktop/deviceActions';

export default function DesktopRemoteDesktopPage({ computers }: {
  computers: GuiComputerNavigation & { identity: GuiCloudIdentity | null };
}) {
  const { baseUrl, userId } = computers.identity ?? {};
  const actions = useMemo(() => baseUrl && userId ? desktopDeviceActions({ baseUrl, userId }) : undefined,
    [baseUrl, userId]);
  const connect = useCallback((deviceId: string, events: ConnectionEvents) => {
    if (!baseUrl || !userId) throw new Error('client.app.pleaseSignInFirst');
    return desktopChatConnection({ baseUrl, userId }, deviceId, events);
  }, [baseUrl, userId]);
  return <RemoteDesktopPage key={JSON.stringify([baseUrl, userId])} devices={computers.devices}
    directory={computers} connect={connect} actions={actions}
    login={computers.authenticated ? undefined : computers.login} localClipboard={localDesktopClipboard} />;
}
