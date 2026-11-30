import { beforeEach, expect, it, vi } from 'vitest';
import { HostedGuiSocket } from './hostedSocket';

const mocks = vi.hoisted(() => ({ open: vi.fn(), request: vi.fn(), close: vi.fn() }));
vi.mock('../../../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: mocks.open }));
beforeEach(() => {
  vi.clearAllMocks();
  mocks.request.mockResolvedValue(null); mocks.close.mockResolvedValue(undefined);
  mocks.open.mockResolvedValue({ result: null, request: mocks.request, close: mocks.close });
});
const flush = async () => { for (let index = 0; index < 10; index++) await Promise.resolve(); };
const authentication = JSON.stringify({ type: 'authenticate', deviceId: 'peer', publicKey: 'ab'.repeat(32) });

it('uses the host channel for authentication and frames without constructing external sockets', async () => {
  const browser = vi.fn(() => { throw new Error('Unexpected external connection'); });
  vi.stubGlobal('WebSocket', browser); vi.stubGlobal('RTCPeerConnection', browser);
  const socket = new HostedGuiSocket({ baseUrl: 'https://cloud.test', userId: 'owner' });
  await flush(); socket.send(authentication); await flush();
  expect(mocks.open).toHaveBeenCalledWith(expect.objectContaining({ command: 'gui_remote_open', args: {
    request: { deviceId: 'peer', publicKey: 'ab'.repeat(32), resume: undefined,
      identity: { baseUrl: 'https://cloud.test', userId: 'owner' } },
  } }));
  socket.send(JSON.stringify({ type: 'signal', payload: { kind: 'key' } })); await flush();
  expect(mocks.request).toHaveBeenCalledWith('gui_remote_send', { request: {
    message: { type: 'signal', payload: { kind: 'key' } },
  } });
  expect(browser).not.toHaveBeenCalled(); socket.close(); await flush();
  expect(mocks.close).toHaveBeenCalledOnce(); vi.unstubAllGlobals();
});

it('closes a late open and never dispatches queued commands after disposal', async () => {
  let finish!: (value: unknown) => void;
  mocks.open.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const socket = new HostedGuiSocket({ baseUrl: 'https://cloud.test', userId: 'owner' });
  await flush(); socket.send(authentication); socket.send('{"type":"relay","payload":"x"}'); socket.close();
  finish({ result: null, request: mocks.request, close: mocks.close }); await flush();
  expect(mocks.request).not.toHaveBeenCalled(); expect(mocks.close).toHaveBeenCalled();
});

it('bounds writes and turns stream failure into one close event', async () => {
  const socket = new HostedGuiSocket({ baseUrl: 'https://cloud.test', userId: 'owner' });
  socket.onclose = vi.fn(); await flush(); socket.send(authentication); await flush();
  expect(() => socket.send(JSON.stringify({ type: 'relay', payload: 'x'.repeat(4 * 1024 * 1024) }))).toThrow();
  const options = mocks.open.mock.calls[0][0];
  options.onState('closed'); options.onState('closed'); await flush();
  expect(socket.readyState).toBe(3); expect(socket.onclose).toHaveBeenCalledExactlyOnceWith({ code: 1006 });
});

it('delivers named relay data and only acknowledges delivered batches', async () => {
  const socket = new HostedGuiSocket(); socket.onmessage = vi.fn();
  await flush(); socket.send('{"type":"file-relay-authenticate","sessionId":"s","ticket":"t"}'); await flush();
  const options = mocks.open.mock.calls[0][0];
  options.onEvent({ sequence: 7, events: [{ type: 'message', data: '{"type":"file-relay-ready","fileBulkV1":true}' }] });
  await flush(); expect(socket.bulkAvailable).toBe(true);
  expect(mocks.request).toHaveBeenCalledWith('gui_remote_ack', { request: { sequence: 7, bulk: false } });
  socket.close();
});
