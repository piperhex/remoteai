import { createGuiToolsClient } from '../../../../../../shared/remote-chat/guiTools';
import { remoteTerminalApi } from '../../../../../../shared/remote-chat/terminalApi';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';
import { invoke, isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { localTerminalFiles } from './pathFiles';
import { sshApi } from './sshApi';
import { watchLocalGuiTool } from '../../../api/guiToolUpdates';

/** Local and hosted AgentHub views attach to the same PC-owned sessions as remote clients. */
export function projectTerminals(identity: GuiCloudIdentity | null) {
  const client = createGuiToolsClient(<T>(request: object) =>
    invoke<T>('agent_hub_terminal', { identity, request }), undefined, undefined, undefined,
    (input, receive, unavailable, disconnected) =>
      watchLocalGuiTool(Object.assign(input, { identity }), receive, unavailable, disconnected)).terminal;
  const api = remoteTerminalApi(client);
  return { client, api: { ...api, files: localTerminalFiles, resolveLink: undefined,
    ssh: { ...client.ssh, profiles: sshApi.profiles, previewMode: sshApi.previewMode,
      probe: sshApi.probe, ensureX11: sshApi.ensureX11 },
    openLinkOnHost: isHostedWebApp ? (_id: string, url: string) => invoke<void>('hosted_open_url', { url }) : undefined,
  } };
}
