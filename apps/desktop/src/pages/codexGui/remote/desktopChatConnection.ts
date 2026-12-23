import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { HostedGuiSocket } from './hostedSocket';
import { createHostedNativePath } from '../../../remoteChat/hostedConnectivity';
import { ChatConnection, type ConnectionEvents } from '../../../../../../shared/remote-chat/client/connection';
import { createDesktopPeer } from '../../../remoteChat/peer';
import { loadDesktopPaths } from '../../../remoteChat/p2pSettings';
import { desktopSessionCrypto } from '../../../remoteChat/sessionCipher';
import { createDesktopNativePath } from '../../../remoteChat/nativePath';
import { createDesktopPacketCompression } from '../../../remoteChat/packetCompression';
import { NativeGuiSocket } from './nativeSocket';
import { AgentCommandConnection } from './agentCommandConnection';
import { NativeFileSocket } from '../../../remoteChat/fileSocket';
import { registerDesktopMappingStream } from '../portForwarding/streamBridge';
import { browserTrustStore, trustedHost, trustScope } from '../../../../../../shared/remote-chat/trustedHost';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';

const desktopScope = {};
const hostedScope = {};

export function desktopChatConnection(identity: GuiCloudIdentity, deviceId: string, events: ConnectionEvents,
  purpose: 'interactive' | 'tools' | 'localAgent' = 'interactive') {
  let socket: HostedGuiSocket | undefined;
  const parent = () => {
    if (!socket) throw new Error('PATH_UNAVAILABLE');
    return socket.hostChannel();
  };
  const options: ConstructorParameters<typeof ChatConnection>[0] = {
    ...events, ...desktopSessionCrypto, deviceId, managePolicyMode: false,
    loadDirectPaths: loadDesktopPaths,
    // A tools-only handshake disables host event delivery for the whole session.
    reuse: purpose === 'tools' ? undefined : {
      scope: isHostedWebApp ? hostedScope : desktopScope, baseUrl: identity.baseUrl, account: identity.userId,
    },
    verifyHostKey: trustedHost(browserTrustStore, trustScope(identity.baseUrl, deviceId)),
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    authorize: async () => ({ baseUrl: identity.baseUrl, accessToken: '' }),
    createSocket: () => isHostedWebApp ? (socket = new HostedGuiSocket(identity, true)) : new NativeGuiSocket(identity),
    createFileSocket: () => isHostedWebApp ? new HostedGuiSocket() : new NativeFileSocket(),
    createPeer: createDesktopPeer,
    createNativePath: isHostedWebApp ? options => createHostedNativePath(options, parent) : createDesktopNativePath,
    createPacketCompression: isHostedWebApp ? undefined : createDesktopPacketCompression,
    registerMappingStream: isHostedWebApp ? undefined : registerDesktopMappingStream,
  };
  return purpose === 'localAgent' ? new AgentCommandConnection(options, identity) : new ChatConnection(options);
}
