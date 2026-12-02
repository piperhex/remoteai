import { invoke } from '../api/backend';
import { ensureSshX11, probeSsh } from '../pages/codexGui/terminal/sshApi';
import type { SshEndpoint, SshX11 } from '../../../../shared/terminal/ssh';

/** The host supplies the authenticated namespace separately from the peer's request body. */
export const remoteTerminals = {
  async request(body: Record<string, unknown>, owner: string): Promise<unknown> {
    switch (body.operation) {
      case 'guiTerminalSshProfiles':
      case 'guiTerminalSshProfileSave':
      case 'guiTerminalSshProfileRemove':
        throw new Error('client.ssh.updateRequired');
      case 'guiTerminalSshProbe': return probeSsh(body.endpoint as SshEndpoint);
      case 'guiTerminalSshEnsureX11': return ensureSshX11(body.options as SshX11);
      default: return invoke('agent_hub_peer_terminal', { owner, request: body });
    }
  },
};
