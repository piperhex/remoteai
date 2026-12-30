import { useCallback, useEffect, useState } from 'react';
import { Button } from 'antd';
import { Monitor } from 'lucide-react';
import { invoke } from '../api/backend';
import type { ComputerUsePermissions } from '../api/computerUse';
import type { GuiCloudIdentity, GuiComputerNavigation } from '../../../../shared/conversation/remote/types';
import { t, useLanguage } from '../../../../shared/localization/browserClient';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { tabletErrorKey, tabletHostPlatform } from '../../../../shared/remote-desktop/tablet';
import { TabletDisplayPage } from '../../../../shared/remote-desktop/views/TabletDisplayPage';
import { localTablet } from '../remoteDesktop/tabletHost';
import { desktopChatConnection } from './codexGui/remote/desktopChatConnection';
import { RemoteDesktopSettingsModal } from './settings/RemoteDesktopSettingsModal';

export default function DesktopTabletDisplayPage({ computers, onBack }: {
  computers: GuiComputerNavigation & { identity: GuiCloudIdentity | null }; onBack: () => void;
}) {
  useLanguage();
  const { baseUrl, userId } = computers.identity ?? {};
  const connect = useCallback((deviceId: string, events: ConnectionEvents) => {
    if (!baseUrl || !userId) throw new Error('client.app.pleaseSignInFirst');
    return desktopChatConnection({ baseUrl, userId }, deviceId, events);
  }, [baseUrl, userId]);
  const local = computers.localDevice;
  const platform = tabletHostPlatform(local?.platform || computers.localSystem?.platform || navigator.platform);
  const devices = computers.devices.filter(item => item.deviceId !== local?.deviceId);
  return <TabletDisplayPage key={JSON.stringify([baseUrl, userId])}
    devices={devices} phones={computers.phones ?? []} connect={connect} onBack={onBack}
    initialHost={computers.current?.deviceId} refresh={computers.refresh}
    login={computers.authenticated ? undefined : computers.login}
    local={isDesktopApp && platform && local ? {
      computer: { ...local, platform, name: local.name || t('client.tabletDisplay.local') },
      operations: localTablet, settings: <Settings platform={platform} />,
    } : undefined} />;
}

type HostPlatform = NonNullable<ReturnType<typeof tabletHostPlatform>>;

async function readiness(platform: HostPlatform) {
  const access = await invoke<{ enabled: boolean; control: boolean }>('remote_desktop_permissions');
  if (!access.enabled || !access.control) return 'client.tabletDisplay.denied';
  if (platform === 'macos') {
    const grants = await invoke<ComputerUsePermissions | null>('remote_desktop_system_permissions');
    if (!grants) return 'client.tabletDisplay.macVersion';
    if (!grants.screenRecording || !grants.accessibility) return 'client.tabletDisplay.macPermissions';
    return undefined;
  }
  const service = await invoke<{ supported: boolean; running: boolean }>('remote_desktop_service_status');
  if (!service.supported || !service.running) return 'client.tabletDisplay.service';
  return undefined;
}

function Settings({ platform }: { platform: HostPlatform }) {
  const [open, show] = useState(false);
  const [issue, setIssue] = useState<ReturnType<typeof tabletErrorKey>>();
  useEffect(() => {
    if (open) return;
    let live = true;
    let checking = false;
    const refresh = () => {
      if (checking) return;
      checking = true;
      void readiness(platform).then(value => { if (live) setIssue(value); })
        .catch(cause => { if (live) setIssue(tabletErrorKey(cause)); })
        .finally(() => { checking = false; });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [open, platform]);
  return <div className="td-settings">
    {issue && <span role="alert">{t(issue)}</span>}
    <Button type="link" onClick={() => show(true)}>{t('client.desktopRemoteSettings.remoteSettings')}</Button>
    {open && <RemoteDesktopSettingsModal open onClose={() => show(false)} />}
  </div>;
}
