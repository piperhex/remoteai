import { MultipathPeer } from '../../../../shared/remote-chat/multipathPeer';
import { RtcPeer } from '../../../../shared/remote-chat/rtcPeer';
import type { PeerFactory, PeerOptions } from '../../../../shared/remote-chat/protocol';
import type { TcpTransport } from './tcpTransport';
import { DesktopTcpNetwork } from './tcpNetwork';
import { createNativeRtcConnection } from '../nativeRtc/connection';

const rtc: PeerFactory = options => new RtcPeer(options,
  () => createNativeRtcConnection({ iceServers: options.iceServers, agentHub: !!options.directPaths }));

/** Both PC roles use the same negotiated paths; older peers keep their original RTC framing. */
export const createDesktopPeer = (options: PeerOptions, transport?: TcpTransport) => {
  const webRtc = options.directPaths?.webRtc !== false;
  if (!options.tcp || !options.sessionId) {
    if (!webRtc) throw new Error('PATH_UNAVAILABLE');
    return rtc(options);
  }
  return new MultipathPeer(options, {
    rtc: webRtc ? rtc : undefined,
    network: options.directPaths?.nativeTcp === false ? undefined
      : new DesktopTcpNetwork(options.sessionId, options.generation ?? 0, transport),
    random: size => crypto.getRandomValues(new Uint8Array(size)),
  });
};
