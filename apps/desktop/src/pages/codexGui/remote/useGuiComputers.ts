import { uiText } from "../../../../../../shared/localization/uiText";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '../../../api/backend';
import { hasLocalBackend } from '../../../../../../shared/platform/localBackend';
import { chatPhones, currentPhone, isAndroidDevice } from '../../../../../../shared/remote-chat/devices';
import type { GuiCloudIdentity, GuiComputer, GuiComputerNavigation, GuiDeviceDirectory } from '../../../../../../shared/conversation/remote/types';

const DEVICE_REFRESH_MS = 15_000;
const scopeOf = (identity: GuiCloudIdentity | null) => identity ? `${identity.baseUrl}\n${identity.userId}` : '';
const available = (device: GuiComputer) => device.online && !isAndroidDevice(device)
  && device.capabilities?.includes('remote-command') === true;

interface ComputerDirectory extends GuiComputerNavigation {
  identity: GuiCloudIdentity | null;
  localName?: string;
  localDevice?: GuiComputer;
  mappingDevices: GuiComputer[];
}

export function useGuiComputers(options: {
  active: boolean; identity: GuiCloudIdentity | null; login: () => void; localAgents?: boolean;
}): ComputerDirectory {
  const [directory, setDirectory] = useState<GuiDeviceDirectory | null>(null);
  const [selected, setSelected] = useState<{
    scope: string; device: GuiComputer | null; phone?: GuiComputer; agent?: GuiComputer;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const refresh = useRef(() => {});
  const scope = scopeOf(options.identity);
  const localDevice = useMemo((): GuiComputer | undefined => {
    if (!scope || !directory?.currentDeviceId || scopeOf(directory.identity) !== scope) return;
    return { deviceId: directory.currentDeviceId, name: directory.currentDeviceName || uiText('client.app.currentComputer'),
      online: true, platform: directory.currentDevicePlatform ?? '', ipAddress: directory.currentDeviceIpAddress };
  }, [directory, scope]);
  const mappingDevices = useMemo(() => {
    if (!scope || !directory || scopeOf(directory.identity) !== scope) return [];
    return localDevice ? [localDevice, ...directory.devices] : directory.devices;
  }, [localDevice, directory, scope]);

  useEffect(() => { setDirectory(null); setSelected(null); setError(''); setLoading(false); }, [scope]);
  useEffect(() => {
    if (!hasLocalBackend || !options.active) return;
    let cancelled = false;
    let pending = false;
    const read = async () => {
      if (pending || cancelled) return;
      pending = true; setLoading(true);
      try {
        const result = await invoke<GuiDeviceDirectory>('codex_gui_devices');
        if (!cancelled && scopeOf(result.identity) === scope) { setDirectory(result); setError(''); }
        else if (!cancelled) { setDirectory(null); setError(uiText("client.workspaceActions.signInAgainToViewOtherComputers")); }
      } catch { if (!cancelled) setError(uiText("client.workspaceActions.couldNotLoadTheComputerListPleaseTryAgain")); }
      finally { pending = false; if (!cancelled) setLoading(false); }
    };
    refresh.current = () => { void read(); };
    void read();
    const timer = scope ? setInterval(() => { void read(); }, DEVICE_REFRESH_MS) : undefined;
    return () => { cancelled = true; clearInterval(timer); refresh.current = () => {}; };
  }, [scope, options.active]);

  const phones = useMemo(() => scope && directory && scopeOf(directory.identity) === scope
    ? chatPhones(directory.phones ?? []) : [], [directory, scope]);
  const selection = selected?.scope === scope ? selected : null;
  useEffect(() => {
    if (!options.localAgents) setSelected(value => value?.agent ? null : value);
  }, [options.localAgents]);
  const devices = directory && scopeOf(directory.identity) === scope ? directory.devices : [];
  const agent = selection?.agent && (devices.find(entry => entry.deviceId === selection.agent?.deviceId)
    ?? { ...selection.agent, online: false });
  const current = selection?.device
    ? directory?.devices.find(entry => entry.deviceId === selection.device?.deviceId)
      ?? { ...selection.device, online: false }
    : null;
  const choose = useCallback((device: GuiComputer | null, phone?: GuiComputer) => {
    if (phone && !phones.some(entry => entry.deviceId === phone.deviceId)) return;
    if (device && (!scope || !directory?.devices.some(entry => entry.deviceId === device.deviceId && entry.online))) {
      return;
    }
    setSelected({ scope, device, phone });
  }, [scope, directory, phones]);
  return {
    localAgents: options.localAgents && scope ? {
      current: agent, label: agent && uiText('client.localAgent.via', { computer: agent.name }),
      title: uiText('client.localAgent.choose'), hint: uiText('client.localAgent.hint'),
      unavailable: uiText('client.localAgent.unavailable'), available,
      choose: candidate => {
        const host = devices.find(entry => entry.deviceId === candidate.deviceId);
        if (host && host.deviceId !== localDevice?.deviceId && available(host)) {
          setSelected({ scope, device: null, agent: host });
        }
      },
    } : undefined,
    phones, phone: currentPhone(phones, selection?.phone),
    localDevice, mappingDevices,
    localSystem: directory?.currentDevicePlatform ? {
      platform: directory.currentDevicePlatform, ipAddress: directory.currentDeviceIpAddress,
    } : undefined,
    localName: scopeOf(directory?.identity ?? null) === scope ? directory?.currentDeviceName ?? undefined : undefined,
    current, identity: options.identity, devices, authenticated: Boolean(scope),
    loading, error, choose, refresh: () => refresh.current(), login: options.login,
  };
}
