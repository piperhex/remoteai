import { useMemo } from 'react';
import { invoke } from '../../../../../shared/platform/localBackend';
import WebhookPage from '../../../../../shared/webhooks/WebhookPage';
import { webhookClient, type WebhookRequest } from '../../../../../shared/webhooks/protocol';
import { accountScopeOf, type PetTarget } from '../../taskPet/targets';
import type { ToolProps } from './ToolHost';

interface Props extends Pick<ToolProps, 'computers' | 'onBack'> {
  inboxDevice?: string;
  onOpenThread: (target: PetTarget) => void;
}

export default function DesktopWebhooks({ computers, onBack, inboxDevice, onOpenThread }: Props) {
  const baseUrl = computers.identity?.baseUrl;
  const userId = computers.identity?.userId;
  const clientFor = useMemo(() => {
    if (!baseUrl || !userId) return;
    const identity = { baseUrl, userId };
    return (deviceId: string) => webhookClient(baseUrl, (request?: WebhookRequest) =>
      invoke('cloud_webhooks', { identity, deviceId, request: request ?? null }));
  }, [baseUrl, userId]);
  const localId = computers.localDevice?.deviceId;
  const open = (deviceId: string, threadId: string) => {
    if (!computers.identity) return;
    onOpenThread(deviceId === localId ? { threadId }
      : { threadId, deviceId, accountScope: accountScopeOf(computers.identity) });
  };
  return <WebhookPage key={JSON.stringify([baseUrl, userId])} devices={computers.mappingDevices}
    localId={localId} initialDeviceId={inboxDevice ?? computers.current?.deviceId ?? localId}
    clientFor={clientFor} deviceRefresh={computers} login={computers.login} onOpenThread={open} onBack={onBack} />;
}
