import WebhookPage from '../../../../../shared/webhooks/WebhookPage';
import type { WebhookClient } from '../../../../../shared/webhooks/protocol';
import { accountScopeOf, type PetTarget } from '../../taskPet/targets';
import type { ToolProps } from './ToolHost';

interface Props extends Pick<ToolProps, 'computers' | 'onBack'> {
  client?: WebhookClient;
  onOpenThread: (target: PetTarget) => void;
}

export default function DesktopWebhooks({ computers, onBack, client, onOpenThread }: Props) {
  const baseUrl = computers.identity?.baseUrl;
  const userId = computers.identity?.userId;
  const localId = computers.localDevice?.deviceId;
  const open = (deviceId: string, threadId: string) => {
    if (!computers.identity) return;
    onOpenThread(deviceId === localId ? { threadId }
      : { threadId, deviceId, accountScope: accountScopeOf(computers.identity) });
  };
  return <WebhookPage key={JSON.stringify([baseUrl, userId])} client={client}
    preferredHost={localId} login={computers.login} onOpenThread={open} onBack={onBack} />;
}
