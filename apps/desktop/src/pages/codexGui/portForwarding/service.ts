import { randomUUID } from '../../../../../../shared/crypto/randomUUID';
import { PortForwardingService as SharedService } from '../../../../../../shared/port-mapping/service';
import { DesktopMappingTunnel } from './streamTunnel';
import type { ForwardingClient } from '../../../../../../shared/port-mapping/service';
import type { PortMapping } from './settings';
import { protocolTunnel } from '../../../../../../shared/port-mapping/protocolTunnel';
import { UdpMappingTunnel } from '../../../../../../shared/port-mapping/udpTunnel';
import { listenUdp } from './udpListener';
import { invoke, isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { HostedMappingTunnel } from './hostedTunnel';
import { BrowserRoutes } from '../../../../../../shared/port-mapping/browserRoutes';
import type { MappingConsumer } from '../../../../../../shared/remote-chat/files';
export const browserRoutes = new BrowserRoutes(routes => isHostedWebApp ? Promise.resolve()
  : invoke('configure_browser_mappings', { routes }));
export type { ForwardingClient, ForwardingEntry } from '../../../../../../shared/port-mapping/service';

export class PortForwardingService extends SharedService {
  constructor(client: ForwardingClient | null, saved: PortMapping[] = [],
    validateTarget?: (target: Omit<PortMapping, 'id'>, id?: string) => void, consumer?: () => MappingConsumer | undefined) {
    super(client, saved, { createId: () => randomUUID(), validateTarget, consumer, resumeOnDisconnect: true,
      createTunnel: (connection, options) => {
        const tunnel = protocolTunnel(options.protocol, {
          tcp: () => isHostedWebApp ? new HostedMappingTunnel(connection, options)
            : new DesktopMappingTunnel(connection, options),
          udp: () => new UdpMappingTunnel(connection, options, listenUdp),
        });
        return options.protocol === 'udp' ? tunnel : browserRoutes.attach(tunnel, options.localPort);
      } });
  }
}
