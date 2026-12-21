import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDesktopPeer } from './peer';
import type { Peer, PeerOptions } from '../../../../shared/remote-chat/protocol';

const state = vi.hoisted(() => ({ rtc: vi.fn(), listen: vi.fn(), connect: vi.fn(), close: vi.fn(), network: vi.fn() }));
vi.mock('./tcpNetwork', () => ({ DesktopTcpNetwork: class {
  listen = state.listen; connect = state.connect; close = state.close;
  constructor(session: string, generation: number) { state.network(session, generation); }
} }));
const peers: Peer[] = [];
vi.mock('../nativeRtc/connection', () => ({ createNativeRtcConnection: state.rtc }));
beforeEach(() => {
  vi.useFakeTimers(); vi.clearAllMocks();
  state.rtc.mockImplementation(() => { throw new Error('RTC unavailable'); });
  state.listen.mockRejectedValue(new Error('Network unavailable'));
  vi.stubGlobal('RTCPeerConnection', class { constructor() { throw new Error('RTC unavailable'); } });
});
afterEach(() => { peers.splice(0).forEach(peer => peer.close()); vi.unstubAllGlobals(); vi.useRealTimers(); });

function options(desktop: boolean): PeerOptions {
  return { sessionId: 'session', generation: 8, desktop, iceServers: [],
    tcp: { servers: [{ host: 'discovery.example', port: 3478 }] },
    signal: vi.fn(), channel: vi.fn(), disconnected: vi.fn() };
}

it.each([false, true])('starts TCP for PC role desktop=%s even if WebRTC cannot start', async desktop => {
  const config = options(desktop);
  const peer = createDesktopPeer(config); peers.push(peer);
  await peer.offer();
  expect(config.signal).toHaveBeenCalledWith({ kind: 'tcp', publicKey: expect.stringMatching(/^[a-f0-9]{64}$/),
    addresses: [] });
  expect(config.channel).toHaveBeenCalledOnce();
  expect(state.network).toHaveBeenCalledWith('session', 8);
  expect(state.listen).toHaveBeenCalledWith(false, expect.any(Function));
  peer.close();
  expect(state.close).toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('does not start TCP against an older peer that did not negotiate it', () => {
  expect(() => createDesktopPeer({ ...options(false), tcp: undefined })).toThrow('RTC unavailable');
  expect(state.network).not.toHaveBeenCalled();
});

it.each(['ipv4', 'ipv6'] as const)('only opens %s listeners when TCP is the selected path', async family => {
  const config = options(false);
  config.directPaths = { family, webRtc: false, easyTier: false, nativeTcp: true, blockedTcp: [] };
  const peer = createDesktopPeer(config); peers.push(peer);
  await peer.offer();
  await peer.accept({ kind: 'sdp', type: 'answer', sdp: 'unused' });
  expect(state.rtc).not.toHaveBeenCalled();
  expect(state.listen).toHaveBeenCalledExactlyOnceWith(family === 'ipv6', expect.any(Function));
  expect(config.channel).toHaveBeenCalledOnce();
});

it('keeps negotiated framing when native TCP is disabled without opening its socket group', () => {
  const close = vi.fn();
  state.rtc.mockReturnValueOnce({ addEventListener: vi.fn(), close });
  const config = options(true);
  config.directPaths = { family: 'all', webRtc: true, easyTier: false, nativeTcp: false, blockedTcp: [] };
  const peer = createDesktopPeer(config);
  expect(config.channel).toHaveBeenCalledOnce();
  expect(state.rtc).toHaveBeenCalledWith({ iceServers: [], agentHub: true });
  expect(state.network).not.toHaveBeenCalled();
  peer.close();
  expect(close).toHaveBeenCalledOnce();
});
