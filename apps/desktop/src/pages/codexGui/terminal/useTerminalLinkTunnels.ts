import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { useEffect, useMemo } from 'react';
import type { GuiToolsClient } from '../../../../../../shared/remote-chat/guiTools';
import { TerminalLinkTunnels } from './linkTunnel';
import { openHostedListenerUrl } from '../portForwarding/hostedListener';

export function useTerminalLinkTunnels(client: GuiToolsClient['terminal']) {
  const scope = useMemo(() => {
    let tunnels: TerminalLinkTunnels | undefined;
    return {
      resolve: (id: string, url: string) => {
        if (isHostedWebApp) return Promise.reject(new Error('client.conversation.couldNotOpenTheLinkPleaseTryAgainShortly'));
        return (tunnels ??= new TerminalLinkTunnels(client)).resolve(id, url);
      },
      openOnHost: async (id: string, url: string) => {
        const address = await (tunnels ??= new TerminalLinkTunnels(client)).resolve(id, url);
        await openHostedListenerUrl(address);
      },
      close: () => { tunnels?.close(); tunnels = undefined; },
    };
  }, [client]);
  useEffect(() => scope.close, [scope]);
  return Object.assign(scope.resolve, { openOnHost: scope.openOnHost });
}
