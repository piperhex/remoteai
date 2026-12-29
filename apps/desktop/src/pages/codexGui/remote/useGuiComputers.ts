import { uiText } from "../../../../../../shared/localization/uiText";
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { invoke } from '../../../api/backend';
import { hasLocalBackend } from '../../../../../../shared/platform/localBackend';
import { subscribeClientUpdate } from '../../../../../../shared/realtime/topicStore';
import { chatPhones, currentPhone } from '../../../../../../shared/remote-chat/devices';
import { projectDeviceId } from '../../../../../../shared/remote-chat/projectComputer';
import { availableAgent, resolveAgentChoice } from '../../../../../../shared/conversation/guiAgentSelection';
import type { GuiCloudIdentity, GuiComputer, GuiComputerNavigation, GuiDeviceDirectory }
  from '../../../../../../shared/conversation/remote/types';

const scopeOf = (identity: GuiCloudIdentity | null) => identity ? `${identity.baseUrl}\n${identity.userId}` : '';

interface ComputerDirectory extends GuiComputerNavigation {
  identity: GuiCloudIdentity | null;
  localName?: string;
  localDevice?: GuiComputer;
  mappingDevices: GuiComputer[];
  workspaceHost: GuiComputer | null;
}

export function useGuiComputers(options: {
  active: boolean; identity: GuiCloudIdentity | null; login: () => void; localAgents?: boolean;
}): ComputerDirectory {
  const [directory, setDirectory] = useState<GuiDeviceDirectory | null>(null);
  const [selected, setSelected] = useState<{
    scope: string; device: GuiComputer | null; phone?: GuiComputer; agent?: GuiComputer;
    request?: GuiComputerNavigation['agentRequest']; localId?: string;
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
    let version = 0;
    const apply = (result: GuiDeviceDirectory) => {
      // A re-registered local endpoint must never be treated as a remote computer.
      setSelected(value => value?.localId && value.localId !== result.currentDeviceId ? null : value);
      setDirectory(result); setError(''); setLoading(false);
    };
    const read = async () => {
      if (pending || cancelled) return;
      const started = version;
      pending = true; setLoading(true);
      try {
        const result = await invoke<GuiDeviceDirectory>('codex_gui_devices');
        if (cancelled || started !== version) return;
        if (scopeOf(result.identity) !== scope) {
          setDirectory(null); setSelected(null);
          setError(uiText("client.workspaceActions.signInAgainToViewOtherComputers"));
          return;
        }
        apply(result);
      } catch {
        if (!cancelled && started === version) {
          setError(uiText("client.workspaceActions.couldNotLoadTheComputerListPleaseTryAgain"));
        }
      }
      finally { pending = false; if (!cancelled) setLoading(false); }
    };
    refresh.current = () => { void read(); };
    const stop = subscribeClientUpdate('devices', data => {
      const result = data as GuiDeviceDirectory;
      if (!scope || !Array.isArray(result?.devices) || scopeOf(result.identity) !== scope) return;
      version++;
      apply(result);
    });
    const unavailable = subscribeClientUpdate('unavailable', () => { if (scope && !version) void read(); });
    if (!scope) void read();
    return () => { cancelled = true; stop(); unavailable(); refresh.current = () => {}; };
  }, [scope, options.active]);

  const phones = useMemo(() => scope && directory && scopeOf(directory.identity) === scope
    ? chatPhones(directory.phones ?? []) : [], [directory, scope]);
  const selection = selected?.scope === scope ? selected : null;
  useEffect(() => {
    if (!options.localAgents) setSelected(value => value?.agent && !value.device ? null : value);
  }, [options.localAgents]);
  const devices = directory && scopeOf(directory.identity) === scope ? directory.devices : [];
  const agent = selection?.agent && (mappingDevices.find(entry => entry.deviceId === selection.agent?.deviceId)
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
  const localAgent = !current && options.localAgents ? agent : undefined;
  const request = selection?.request;
  return {
    workspaceHost: current ? agent ?? current : localAgent ?? null,
    agentRequest: request,
    finishAgentRequest: () => setSelected(value => value && value.request === request
      ? { ...value, request: undefined } : value),
    chooseAgent: (computer, candidate) => {
      const choice = resolveAgentChoice({ devices, localDevice }, computer, candidate);
      if (!choice) return;
      setSelected({ scope, device: choice.project, request: choice.request,
        localId: candidate ? undefined : choice.agent.deviceId,
        agent: choice.request.project ? choice.agent : undefined });
    },
    localAgents: options.localAgents && scope ? {
      current: localAgent,
      choose: candidate => {
        const host = devices.find(entry => entry.deviceId === candidate.deviceId);
        if (host && host.deviceId !== localDevice?.deviceId && availableAgent(host)) {
          setSelected({ scope, device: null, agent: host, localId: localDevice?.deviceId,
            request: localDevice && projectDeviceId(localDevice.deviceId)
              ? { agentId: host.deviceId, project: localDevice } : undefined });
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
