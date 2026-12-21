import { beforeEach, expect, it, vi } from 'vitest';
import { createDesktopPeer } from './peer';
import type { PeerOptions } from '../../../../shared/remote-chat/protocol';

const rtc = vi.hoisted(() => vi.fn());
vi.mock('../nativeRtc/connection', () => ({ createNativeRtcConnection: rtc }));
beforeEach(() => { rtc.mockReset(); });

function options(): PeerOptions {
  return { iceServers: [], signal: vi.fn(), channel: vi.fn(), disconnected: vi.fn() };
}

it('does not open a peer when only EasyTier is enabled', () => {
  const directPaths = { webRtc: false, easyTier: true };
  expect(() => createDesktopPeer({ ...options(), directPaths })).toThrow('PATH_UNAVAILABLE');
  expect(rtc).not.toHaveBeenCalled();
});

it('propagates a failed WebRTC setup to the session for recovery', () => {
  rtc.mockImplementationOnce(() => { throw new Error('RTC unavailable'); });
  expect(() => createDesktopPeer(options())).toThrow('RTC unavailable');
});

it.each([false, true])('uses the configured WebRTC policy for agentHub=%s', agentHub => {
  const close = vi.fn();
  rtc.mockReturnValueOnce({ addEventListener: vi.fn(), close });
  const config = options();
  if (agentHub) config.directPaths = { webRtc: true, easyTier: true };
  const peer = createDesktopPeer(config);
  expect(rtc).toHaveBeenCalledWith({ iceServers: [], agentHub });
  expect(config.channel).not.toHaveBeenCalled();
  peer.close();
  expect(close).toHaveBeenCalledOnce();
});
