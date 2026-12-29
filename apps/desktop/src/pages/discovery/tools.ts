import { BarChart3, Bot, Cable, EthernetPort, FileSpreadsheet, FolderOpen, Mail, Network,
  NotebookPen, Presentation, Projector, ShieldCheck, Tablet, Webhook } from 'lucide-react';
import { AndroidMenuIcon } from '../../../../../shared/navigation/AndroidMenuIcon';
import { RemoteDesktopMenuIcon } from '../../../../../shared/navigation/RemoteDesktopMenuIcon';
import { SshIcon } from '../../../../../shared/terminal/SshIcon';
import { displayText } from '../../../../../shared/localization/messages';
import { hasLocalBackend, isHostedWebApp } from '../../../../../shared/platform/localBackend';
import { canInitiateTablet } from '../../../../../shared/navigation/tabletInitiator';
import { LogDiagnosticsIcon } from '../../components/dashboard/LogDiagnosticsIcon';
import type { Translate } from '../../i18n';
import remoteDesktop from './art/remoteDesktop.webp';
import androidDisplay from './art/android-display.svg';
import tabletDisplay from './art/tablet-display.svg';
import portMappings from './art/portMappings.webp';
import ports from './art/ports.webp';
import ssh from './art/ssh.webp';
import logDiagnostics from './art/logDiagnostics.webp';
import coze from './art/coze.webp';
import sessions from './art/sessions.webp';
import tokens from './art/tokens.webp';
import totp from './art/totp.webp';
import mailbox from './art/mailbox.webp';
import webhooks from './art/webhooks.svg';
import mindMap from './art/mind-map.webp';
import notes from './art/notes.webp';
import workbooks from './art/workbooks.webp';
import presentations from './art/presentations.svg';
import boards from './art/boards.svg';

const tools = [
  { page: 'remoteDesktop', icon: RemoteDesktopMenuIcon, image: remoteDesktop, backend: true,
    label: () => displayText('client.remoteDesktop.remoteDesktop') },
  { page: 'tablet-display', icon: Tablet, image: tabletDisplay, backend: true,
    label: () => displayText('client.tabletDisplay.title') },
  { page: 'android-display', icon: AndroidMenuIcon, image: androidDisplay, backend: true,
    label: () => displayText('client.discovery.connectPhone') },
  { page: 'portMappings', icon: Cable, image: portMappings, backend: true,
    label: () => displayText('client.portForwarding.portMapping') },
  { page: 'ports', icon: EthernetPort, image: ports, backend: true,
    label: () => displayText('client.portManager.title') },
  { page: 'ssh', icon: SshIcon, image: ssh, backend: true, label: () => displayText('client.discovery.ssh') },
  { page: 'logDiagnostics', icon: LogDiagnosticsIcon, image: logDiagnostics, backend: false,
    label: (t: Translate) => t('logDiagnostics.title') },
  { page: 'coze', icon: Bot, image: coze, backend: false, label: () => 'Coze' },
  { page: 'sessions', icon: FolderOpen, image: sessions, backend: false, label: (t: Translate) => t('nav.sessions') },
  { page: 'tokens', icon: BarChart3, image: tokens, backend: false, label: (t: Translate) => t('nav.tokenUsage') },
  { page: 'totp', icon: ShieldCheck, image: totp, backend: false, label: (t: Translate) => t('totp.action') },
  { page: 'mailbox', icon: Mail, image: mailbox, backend: false, label: () => displayText('client.mail.title') },
  { page: 'webhooks', icon: Webhook, image: webhooks, backend: true, label: () => displayText('client.webhooks.title') },
  { page: 'notes', icon: NotebookPen, image: notes, backend: false, label: () => displayText('client.notes.title') },
  { page: 'workbooks', icon: FileSpreadsheet, image: workbooks, backend: false,
    label: () => displayText('client.workbooks.title') },
  { page: 'presentations', icon: Projector, image: presentations, backend: false,
    label: () => displayText('client.presentations.title') },
  { page: 'mind-map', icon: Network, image: mindMap, backend: false, label: () => displayText('client.mindMap.title') },
  { page: 'boards', icon: Presentation, image: boards, backend: false,
    label: () => displayText('client.boards.title') },
] as const;

export type DiscoveryTool = typeof tools[number]['page'];
export const tabletDisplayAvailable = hasLocalBackend && (!isHostedWebApp || canInitiateTablet);
export const discoveryTools = tools.filter(tool => !tool.backend || hasLocalBackend)
  .filter(tool => tool.page !== 'tablet-display' || tabletDisplayAvailable);

export function isDiscoveryTool(value: string): value is DiscoveryTool {
  if (value === 'tablet-display') return tabletDisplayAvailable;
  return tools.some(tool => tool.page === value);
}
