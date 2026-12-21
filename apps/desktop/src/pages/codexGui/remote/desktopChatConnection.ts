import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { HostedGuiSocket } from './hostedSocket';
import { hostedTcpTransport, createHostedNativePath } from '../../../remoteChat/hostedConnectivity';
import { ChatConnection, type ConnectionEvents } from '../../../../../../shared/remote-chat/client/connection';
import { createDesktopPeer } from '../../../remoteChat/peer';
import { loadDesktopPaths } from '../../../remoteChat/p2pSettings';
import { desktopSessionCrypto } from '../../../remoteChat/sessionCipher';
import { createDesktopNativePath } from '../../../remoteChat/nativePath';
import { createDesktopPacketCompression } from '../../../remoteChat/packetCompression';
import { NativeGuiSocket } from './nativeSocket';
import { NativeFileSocket } from '../../../remoteChat/fileSocket';
import { registerDesktopMappingStream } from '../portForwarding/streamBridge';
import { browserTrustStore, trustedHost, trustScope } from '../../../../../../shared/remote-chat/trustedHost';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';

const desktopScope = {};
const hostedScope = {};

export function desktopChatConnection(identity: GuiCloudIdentity, deviceId: string, events: ConnectionEvents,
  purpose: 'interactive' | 'tools' = 'interactive') {
  let socket: HostedGuiSocket | undefined;
  const parent = () => {
    if (!socket) throw new Error('PATH_UNAVAILABLE');
    return socket.hostChannel();
  };
  return new ChatConnection({
    ...events, ...desktopSessionCrypto, deviceId, tcpPunch: true, managePolicyMode: false,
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
    createPeer: options => createDesktopPeer(options, isHostedWebApp ? hostedTcpTransport(parent) : undefined),
    createNativePath: isHostedWebApp ? options => createHostedNativePath(options, parent) : createDesktopNativePath,
    createPacketCompression: isHostedWebApp ? undefined : createDesktopPacketCompression,
    registerMappingStream: isHostedWebApp ? undefined : registerDesktopMappingStream,
  });
}
