import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button } from 'antd';
import { invoke } from '../api/backend';
import type { ComputerUsePermission, ComputerUsePermissions } from '../api/computerUse';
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
      macPermissionIssue: platform === 'macos' ? retry => <Settings platform={platform} retry={retry} /> : undefined,
    } : undefined} />;
}

type HostPlatform = NonNullable<ReturnType<typeof tabletHostPlatform>>;
type Readiness = ReturnType<typeof tabletErrorKey> | ComputerUsePermission | 'restart' | 'captureDenied' | undefined;

async function readiness(platform: HostPlatform, permissionDenied: boolean): Promise<Readiness> {
  if (!permissionDenied) {
    const access = await invoke<{ enabled: boolean; control: boolean }>('remote_desktop_permissions');
    if (!access.enabled || !access.control) return 'client.tabletDisplay.denied';
  }
  if (platform === 'macos') {
    const grants = await invoke<ComputerUsePermissions | null>('remote_desktop_system_permissions');
    if (!grants) return permissionDenied ? 'client.tabletDisplay.macPermissions' : 'client.tabletDisplay.macVersion';
    if (grants.restartRequired?.length) return 'restart';
    if (!grants.screenRecording) return 'screenRecording';
    if (!grants.accessibility) return 'accessibility';
    return undefined;
  }
  const service = await invoke<{ supported: boolean; running: boolean }>('remote_desktop_service_status');
  return service.supported && service.running ? undefined : 'client.tabletDisplay.service';
}

function useReadiness(platform: HostPlatform, open: boolean, permissionDenied: boolean) {
  const [status, setStatus] = useState<Readiness>(permissionDenied ? 'client.tabletDisplay.macPermissions' : undefined);
  useEffect(() => {
    if (open) return;
    let live = true;
    let checking = false;
    const refresh = () => {
      if (checking) return;
      checking = true;
      void readiness(platform, permissionDenied).then(value => {
        if (!live) return;
        // A fresh capture helper may be denied while both cached grants still read as enabled.
        // Once we actually observe a missing grant, a subsequent healthy check clears it.
        setStatus(previous => {
          if (permissionDenied && !value && (previous === 'client.tabletDisplay.macPermissions'
            || previous === 'captureDenied')) return 'captureDenied';
          return value;
        });
      })
        .catch(cause => {
          if (live) setStatus(permissionDenied ? 'client.tabletDisplay.macPermissions' : tabletErrorKey(cause));
        })
        .finally(() => { checking = false; });
    };
    refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [open, platform, permissionDenied]);
  return status;
}

function permissionProblem(status: Readiness) {
  if (status === 'restart') return { message: t('client.remoteDesktop.allowAccessAgainThenRestartTheApp') };
  if (status === 'accessibility') return {
    permission: 'accessibility' as const,
    message: t('client.remoteDesktop.enableAccessibilityInRemoteSettingsOnYourMacThenReconnect'),
    label: t('client.remoteDesktop.repairAccessibilityPermission.2506de'),
  };
  if (status === 'screenRecording' || status === 'captureDenied') return {
    permission: 'screenRecording' as const,
    message: t('client.remoteDesktop.enableScreenRecordingInRemoteSettingsOnYourMacThen'),
    label: t('client.remoteDesktop.repairScreenRecordingPermission.4b032f'),
  };
  return status && { message: t(status) };
}

function Settings({ platform, retry }: { platform: HostPlatform; retry?: ReactNode }) {
  const [dialog, show] = useState<'settings' | ComputerUsePermission>();
  const status = useReadiness(platform, !!dialog, !!retry);
  const problem = permissionProblem(status);
  const settings = <Button className="td-open-settings" type="link" onClick={() => show('settings')}>
    {t('client.desktopRemoteSettings.remoteSettings')}
  </Button>;
  const warning = problem && <div className={retry ? 'td-row td-error' : 'td-settings'}>
    <span role="alert" className={problem.permission || status === 'restart' ? 'td-mac-permission' : undefined}>
      {problem.message}
    </span>
    {problem.permission && <Button type={retry ? 'default' : 'link'}
      onClick={() => show(problem.permission)}>{problem.label}</Button>}
    {retry && !problem.permission && settings}
    {retry}
  </div>;
  return <>
    {!retry && settings}
    {warning}
    {dialog && <RemoteDesktopSettingsModal open initialRepair={dialog === 'settings' ? undefined : dialog}
      onClose={() => show(undefined)} />}
  </>;
}
