import { Bot, Cable, Monitor, Server } from 'lucide-react';
import { displayText } from '../../../../../shared/localization/messages';
import { hasLocalBackend } from '../../../../../shared/platform/localBackend';
import { LogDiagnosticsIcon } from '../../components/dashboard/LogDiagnosticsIcon';
import type { Translate } from '../../i18n';
import remoteDesktop from './art/remoteDesktop.webp';
import portMappings from './art/portMappings.webp';
import ssh from './art/ssh.webp';
import logDiagnostics from './art/logDiagnostics.webp';
import coze from './art/coze.webp';

const tools = [
  { page: 'remoteDesktop', icon: Monitor, image: remoteDesktop, backend: true,
    label: () => displayText('client.remoteDesktop.remoteDesktop') },
  { page: 'portMappings', icon: Cable, image: portMappings, backend: true,
    label: () => displayText('client.portForwarding.portMapping') },
  { page: 'ssh', icon: Server, image: ssh, backend: true, label: () => displayText('client.discovery.ssh') },
  { page: 'logDiagnostics', icon: LogDiagnosticsIcon, image: logDiagnostics, backend: false,
    label: (t: Translate) => t('logDiagnostics.title') },
  { page: 'coze', icon: Bot, image: coze, backend: false, label: () => 'Coze' },
] as const;

export type DiscoveryTool = typeof tools[number]['page'];
export const discoveryTools = tools.filter(tool => !tool.backend || hasLocalBackend);

export function isDiscoveryTool(value: string): value is DiscoveryTool {
  return tools.some(tool => tool.page === value);
}
