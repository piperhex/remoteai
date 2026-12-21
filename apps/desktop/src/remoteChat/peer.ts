import { RtcPeer } from '../../../../shared/remote-chat/rtcPeer';
import type { PeerFactory } from '../../../../shared/remote-chat/protocol';
import { createNativeRtcConnection } from '../nativeRtc/connection';

export const createDesktopPeer: PeerFactory = options => {
  if (options.directPaths?.webRtc === false) throw new Error('PATH_UNAVAILABLE');
  return new RtcPeer(options, () => createNativeRtcConnection({
    iceServers: options.iceServers, agentHub: !!options.directPaths,
  }));
};
