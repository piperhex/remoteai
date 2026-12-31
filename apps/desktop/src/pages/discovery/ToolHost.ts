import type { ChatState } from '../../../../../shared/remote-chat/client/types';
import type { AndroidClient } from '../../../../../shared/android-display/protocol';
import type { PortClient } from '../../../../../shared/port-manager/protocol';
import type { useGuiComputers } from '../codexGui/remote/useGuiComputers';

export interface RemoteToolHost extends Pick<ChatState,
  'ready' | 'portManagerSupported' | 'androidDisplaySupported' | 'connectionIssue'> {
  scope: string;
  ports: PortClient;
  android: AndroidClient;
}

export type ReportToolHost = (host?: RemoteToolHost) => void;

export interface ToolProps {
  computers: ReturnType<typeof useGuiComputers>;
  host?: RemoteToolHost;
  onBack: () => void;
}

export function selectedHost({ computers, host }: ToolProps, deviceId: string | undefined) {
  const { identity, devices } = computers;
  const scope = JSON.stringify([identity?.baseUrl, identity?.userId, deviceId]);
  const selected = devices.find(device => device.deviceId === deviceId);
  const connection = host?.scope === scope ? host : undefined;
  return { scope, selected, connection };
}
