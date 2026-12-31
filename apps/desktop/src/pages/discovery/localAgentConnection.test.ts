// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { localAgentConnection, localProjectConnection } from './localAgentConnection';

const relay = vi.hoisted(() => ({ forward: vi.fn(), release: vi.fn() }));
vi.mock('../../remoteChat/desktopProjectRelay', () => ({ desktopProjectRelay: () => relay }));
vi.mock('../codexGui/session', () => ({ retainGuiSession: () => () => {}, getGuiController: vi.fn() }));
vi.mock('../../remoteChat/acknowledgedMessages', () => ({ acknowledgedMessages: { subscribe: () => () => {} } }));
vi.mock('../../remoteChat/queue', () => ({ remoteQueue: { subscribe: () => () => {} } }));
vi.mock('../codexGui/composerBridge', () => ({ guiComposer: { subscribe: () => () => {} } }));
vi.mock('../../../../../shared/conversation/api', () => ({
  guiApi: { subscribe: async () => () => {} },
}));

const operation = { operation: 'agentProjectForward', deviceId: '00000000-0000-4000-8000-000000000001',
  input: { operation: 'guiProjects' } };

beforeEach(() => { vi.clearAllMocks(); });

it('uses the local agent without connecting to itself and releases its project link on exit', async () => {
  const events = { ready: vi.fn(), error: vi.fn(), mode: vi.fn(), event: vi.fn() };
  const session = localProjectConnection(events);
  relay.forward.mockResolvedValue([{ cwd: 'F:/storefront' }]);
  session.start();
  await expect(session.request('request', operation)).resolves.toEqual([{ cwd: 'F:/storefront' }]);
  expect(events.mode).toHaveBeenCalledWith('direct');
  expect(events.ready).toHaveBeenCalledOnce();
  expect(relay.forward).toHaveBeenCalledExactlyOnceWith(expect.any(String), operation);
  session.stop();
  expect(relay.release).toHaveBeenCalledOnce();
  await expect(session.request('request', operation)).rejects.toThrow();
  expect(relay.forward).toHaveBeenCalledOnce();
});

it('keeps ordinary Discovery sessions isolated from project forwarding', async () => {
  const session = localAgentConnection({ ready: vi.fn(), error: vi.fn(), mode: vi.fn(), event: vi.fn() });
  session.start();
  await expect(session.request('request', operation)).rejects.toThrow();
  expect(relay.forward).not.toHaveBeenCalled();
  session.stop();
});
