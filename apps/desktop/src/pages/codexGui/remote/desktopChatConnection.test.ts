import { beforeEach, expect, it, vi } from 'vitest';
import { desktopChatConnection } from './desktopChatConnection';
import type { ChatConnection } from '../../../../../../shared/remote-chat/client/connection';

const setup = vi.hoisted(() => ({ hosted: true, options: undefined as unknown,
  invoke: vi.fn(), peer: vi.fn(), native: vi.fn(), hostedNative: vi.fn(), tcp: vi.fn(), socket: vi.fn() }));
vi.mock('../../../../../../shared/platform/localBackend', () => ({
  get isHostedWebApp() { return setup.hosted; }, hasLocalBackend: true, invoke: setup.invoke,
}));
vi.mock('../../../../../../shared/remote-chat/client/connection', () => ({ ChatConnection: class {
  constructor(options: unknown) { setup.options = options; }
} }));
vi.mock('../../../remoteChat/sessionCipher', () => ({ desktopSessionCrypto: {} }));
vi.mock('../../../remoteChat/packetCompression', () => ({ createDesktopPacketCompression: vi.fn() }));
vi.mock('../../../remoteChat/nativePath', () => ({ createDesktopNativePath: setup.native }));
vi.mock('../../../remoteChat/peer', () => ({ createDesktopPeer: setup.peer }));
vi.mock('../../../remoteChat/hostedConnectivity', () => ({
  createHostedNativePath: setup.hostedNative, hostedTcpTransport: setup.tcp,
}));
vi.mock('../portForwarding/streamBridge', () => ({ registerDesktopMappingStream: vi.fn() }));
vi.mock('./hostedSocket', () => ({ HostedGuiSocket: class {
  constructor(...args: unknown[]) { setup.socket(...args); }
  hostChannel = async () => 'parent';
} }));
vi.mock('./nativeSocket', () => ({ NativeGuiSocket: class {} }));
vi.mock('../../../remoteChat/fileSocket', () => ({ NativeFileSocket: class {} }));

beforeEach(() => { vi.clearAllMocks(); setup.tcp.mockReturnValue('hosted-tcp'); });

it('shares interactive connections within the same host and keeps tools and hosted sessions separate', () => {
  const identity = { baseUrl: 'https://cloud.test', userId: 'owner' };
  const events = { mode: vi.fn(), ready: vi.fn(), event: vi.fn(), error: vi.fn() };
  const scope = (hosted: boolean, purpose?: 'tools') => {
    setup.hosted = hosted;
    desktopChatConnection(identity, 'peer', events, purpose);
    return (setup.options as ConstructorParameters<typeof ChatConnection>[0]).reuse;
  };
  const first = scope(false);
  expect(first).toMatchObject({ baseUrl: identity.baseUrl, account: identity.userId });
  expect(scope(false)?.scope).toBe(first?.scope);
  expect(scope(true)?.scope).not.toBe(first?.scope);
  expect(scope(false, 'tools')).toBeUndefined();
  expect(scope(true, 'tools')).toBeUndefined();
});

it.each([true, false])('retains all negotiated traversal paths with hosted=%s', async hosted => {
  setup.hosted = hosted;
  const identity = { baseUrl: 'https://cloud.test', userId: 'owner' };
  desktopChatConnection(identity, 'peer', { mode: vi.fn(), ready: vi.fn(), event: vi.fn(), error: vi.fn() });
  const options = setup.options as ConstructorParameters<typeof ChatConnection>[0];
  expect(options.tcpPunch).toBe(true);
  const defaults = { webRtc: true, nativeTcp: true, easyTier: true, family: 'all', blockedTcp: [] };
  setup.invoke.mockResolvedValueOnce(defaults);
  expect(await options.loadDirectPaths?.()).toEqual(defaults);
  expect(setup.invoke).toHaveBeenCalledWith('agent_hub_p2p_paths');
  setup.invoke.mockRejectedValueOnce(new Error('Cannot read preferences'));
  expect(await options.loadDirectPaths?.()).toEqual({
    webRtc: false, nativeTcp: false, easyTier: false, family: 'all', blockedTcp: [],
  });
  options.createSocket?.('unused');
  const peer = { iceServers: [], channel: vi.fn(), signal: vi.fn(), disconnected: vi.fn() };
  options.createPeer(peer);
  expect(setup.peer).toHaveBeenCalledWith(peer, hosted ? 'hosted-tcp' : undefined);
  if (hosted) {
    expect(setup.socket).toHaveBeenCalledWith(identity, true);
    const parent = setup.tcp.mock.calls[0][0];
    expect(await parent()).toBe('parent');
    options.createNativePath?.({ sessionId: 'session', desktop: false, config: {
      secret: 'ab'.repeat(32), servers: [], stunServers: [], expiresAt: 1000 } });
    expect(setup.hostedNative).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session' }), parent);
  } else {
    expect(options.createNativePath).toBe(setup.native);
    expect(setup.tcp).not.toHaveBeenCalled();
  }
});
