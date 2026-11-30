import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { HostedGuiSocket } from './hostedSocket';
import { RtcPeer } from '../../../../../../shared/remote-chat/rtcPeer';
import { createNativeRtcConnection } from '../../../nativeRtc/connection';
import { ChatConnection, type ConnectionEvents } from '../../../../../../shared/remote-chat/client/connection';
import { createDesktopPeer } from '../../../remoteChat/peer';
import { desktopSessionCrypto } from '../../../remoteChat/sessionCipher';
import { createDesktopNativePath } from '../../../remoteChat/nativePath';
import { createDesktopPacketCompression } from '../../../remoteChat/packetCompression';
import { NativeGuiSocket } from './nativeSocket';
import { NativeFileSocket } from '../../../remoteChat/fileSocket';
import { registerDesktopMappingStream } from '../portForwarding/streamBridge';
import { browserTrustStore, trustedHost, trustScope } from '../../../../../../shared/remote-chat/trustedHost';
import type { GuiCloudIdentity } from '../../../../../../shared/conversation/remote/types';

export function desktopChatConnection(identity: GuiCloudIdentity, deviceId: string, events: ConnectionEvents) {
  return new ChatConnection({
    ...events, ...desktopSessionCrypto, deviceId, tcpPunch: !isHostedWebApp, managePolicyMode: false,
    verifyHostKey: trustedHost(browserTrustStore, trustScope(identity.baseUrl, deviceId)),
    randomBytes: (length) => crypto.getRandomValues(new Uint8Array(length)),
    authorize: async () => ({ baseUrl: identity.baseUrl, accessToken: '' }),
    createSocket: () => isHostedWebApp ? new HostedGuiSocket(identity) : new NativeGuiSocket(identity),
    createFileSocket: () => isHostedWebApp ? new HostedGuiSocket() : new NativeFileSocket(),
    createPeer: isHostedWebApp ? options => new RtcPeer(options,
      () => createNativeRtcConnection({ iceServers: options.iceServers })) : createDesktopPeer,
    createNativePath: isHostedWebApp ? undefined : createDesktopNativePath,
    createPacketCompression: isHostedWebApp ? undefined : createDesktopPacketCompression,
    registerMappingStream: isHostedWebApp ? undefined : registerDesktopMappingStream,
  });
}
