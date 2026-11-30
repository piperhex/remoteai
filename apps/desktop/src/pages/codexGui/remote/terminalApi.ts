import { remoteTerminalApi as createApi } from '../../../../../../shared/remote-chat/terminalApi';
import type { TerminalApi } from '../../../../../../shared/terminal/types';
import type { useTerminalLinkTunnels } from '../terminal/useTerminalLinkTunnels';

export function remoteTerminalApi(client: Parameters<typeof createApi>[0],
  links: ReturnType<typeof useTerminalLinkTunnels>): TerminalApi {
  return { ...createApi(client, links), openLinkOnHost: links.openOnHost };
}
