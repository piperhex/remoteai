import { useCallback, useEffect, useState } from 'react';
import { Button } from 'antd';
import { Monitor } from 'lucide-react';
import { invoke } from '../api/backend';
import type { GuiCloudIdentity, GuiComputerNavigation } from '../../../../shared/conversation/remote/types';
import { t } from '../../../../shared/localization/browserClient';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { tabletErrorKey } from '../../../../shared/remote-desktop/tablet';
import { TabletDisplayPage } from '../../../../shared/remote-desktop/views/TabletDisplayPage';
import { localTablet } from '../remoteDesktop/tabletHost';
import { desktopChatConnection } from './codexGui/remote/desktopChatConnection';
import { RemoteDesktopSettingsModal } from './settings/RemoteDesktopSettingsModal';

export default function DesktopTabletDisplayPage({ computers, onBack }: {
  computers: GuiComputerNavigation & { identity: GuiCloudIdentity | null }; onBack: () => void;
}) {
  const { baseUrl, userId } = computers.identity ?? {};
  const connect = useCallback((deviceId: string, events: ConnectionEvents) => {
    if (!baseUrl || !userId) throw new Error('client.app.pleaseSignInFirst');
    return desktopChatConnection({ baseUrl, userId }, deviceId, events);
  }, [baseUrl, userId]);
  const local = computers.localDevice;
  const platform = local?.platform || computers.localSystem?.platform || navigator.platform;
  const windows = ['windows', 'win32'].includes(platform.toLowerCase());
  const devices = computers.devices.filter(item => item.deviceId !== local?.deviceId);
  return <TabletDisplayPage key={JSON.stringify([baseUrl, userId])}
    devices={devices} phones={computers.phones ?? []} connect={connect} onBack={onBack}
    initialHost={computers.current?.deviceId} refresh={computers.refresh}
    login={computers.authenticated ? undefined : computers.login}
    local={isDesktopApp && windows && local ? {
      computer: { ...local, platform, name: local.name || t('client.tabletDisplay.local') },
      operations: localTablet, settings: <Settings />,
    } : undefined} />;
}

async function readiness() {
  const [service, access] = await Promise.all([
    invoke<{ supported: boolean; running: boolean }>('remote_desktop_service_status'),
    invoke<{ enabled: boolean; control: boolean }>('remote_desktop_permissions'),
  ]);
  if (!access.enabled || !access.control) return 'client.tabletDisplay.denied';
  if (!service.supported || !service.running) return 'client.tabletDisplay.unsupported';
  return undefined;
}

function Settings() {
  const [open, show] = useState(false);
  const [issue, setIssue] = useState<ReturnType<typeof tabletErrorKey>>();
  useEffect(() => {
    if (open) return;
    let live = true;
    void readiness().then(value => { if (live) setIssue(value); })
      .catch(cause => { if (live) setIssue(tabletErrorKey(cause)); });
    return () => { live = false; };
  }, [open]);
  return <div className="td-settings">
    {issue && <span role="alert">{t(issue)}</span>}
    <Button type="link" onClick={() => show(true)}>{t('client.desktopRemoteSettings.remoteSettings')}</Button>
    {open && <RemoteDesktopSettingsModal open onClose={() => show(false)} />}
  </div>;
}
