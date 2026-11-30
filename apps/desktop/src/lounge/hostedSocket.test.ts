import { afterEach, expect, it, vi } from 'vitest';
import { openHostedChannel, type HostedChannel } from '../../../../shared/platform/hostedChannel';
import { HostedLoungeSocket } from './hostedSocket';
import { encodeBase64 } from '../remoteChat/hostedBytes';
import { MAX_FRAME_BYTES } from '../../../../shared/lounge/types';

vi.mock('../../../../shared/platform/hostedChannel', () => ({ openHostedChannel: vi.fn() }));
const identity = { baseUrl: 'https://cloud.example.test', userId: 'owner' };
type Options = Parameters<typeof openHostedChannel<null, unknown>>[0];
const sockets: HostedLoungeSocket[] = [];
afterEach(() => { sockets.forEach(socket => socket.close()); sockets.length = 0; vi.restoreAllMocks(); vi.useRealTimers(); });

function fixture(endpoint: 'messages' | 'transfers' = 'messages') {
  let options: Options | undefined;
  const request = vi.fn(async (_command: string, _args?: Record<string, unknown>): Promise<unknown> => undefined);
  const close = vi.fn(async () => {});
  const channel: HostedChannel<null> = { result: null, close,
    request: <T,>(command: string, args?: Record<string, unknown>) => request(command, args) as Promise<T> };
  vi.mocked(openHostedChannel).mockImplementationOnce(async value => { options = value; return channel; });
  const socket = new HostedLoungeSocket(identity, endpoint); sockets.push(socket);
  return { socket, request, close, options: () => options!, ready: () => options!.onEvent({ type: 'ready' }, 'lounge'),
    frame: (value: unknown) => options!.onEvent(value, 'lounge') };
}

it('selects fixed host endpoints and waits for the host socket before announcing open', () => {
  const { socket, ready, options } = fixture('transfers');
  socket.onopen = vi.fn();
  expect(options()).toMatchObject({ command: 'hosted_lounge_open', args: { identity, endpoint: 'transfers' } });
  expect(options().args).not.toHaveProperty('url');
  expect(socket.readyState).toBe(0);
  expect(() => socket.send('{}')).toThrow();
  ready(); ready();
  expect(socket.onopen).toHaveBeenCalledOnce();
  expect(socket.bulkAvailable).toBe(false);
});

it('sends ordered bounded UTF-8 fragments, then drains bufferedAmount', async () => {
  const { socket, ready, request } = fixture(); ready();
  const text = JSON.stringify({ type: 'message', text: '汉😀'.repeat(50_000) });
  socket.send(text);
  await vi.waitFor(() => expect(socket.bufferedAmount).toBe(0));
  const chunks = request.mock.calls.map(([, args]) => args!);
  expect(chunks).toHaveLength(2);
  expect(chunks[0]).toMatchObject({ offset: 0, total: new TextEncoder().encode(text).length });
  expect(chunks[1].offset).toBe(256 * 1024);
  expect(request.mock.calls.every(([command]) => command === 'hosted_lounge_send')).toBe(true);
  const encoded = chunks.map(chunk => Uint8Array.from(atob(String(chunk.data)), c => c.charCodeAt(0)));
  const bytes = new Uint8Array(encoded.reduce((sum, value) => sum + value.length, 0));
  let offset = 0; for (const chunk of encoded) { bytes.set(chunk, offset); offset += chunk.length; }
  expect(new TextDecoder().decode(bytes)).toBe(text);
});

it('reassembles split UTF-8 messages and closes on a repeated or oversized fragment', async () => {
  const { socket, ready, frame, close } = fixture(); ready(); socket.onmessage = vi.fn();
  const bytes = new TextEncoder().encode('汉😀');
  frame({ type: 'chunk', offset: 0, total: bytes.length, data: encodeBase64(bytes.subarray(0, 2)) });
  expect(socket.onmessage).not.toHaveBeenCalled();
  frame({ type: 'chunk', offset: 2, total: bytes.length, data: encodeBase64(bytes.subarray(2)) });
  expect(socket.onmessage).toHaveBeenCalledWith({ data: '汉😀' });
  frame({ type: 'chunk', offset: 0, total: MAX_FRAME_BYTES + 1, data: 'eA==' });
  expect(socket.readyState).toBe(3);
  await vi.waitFor(() => expect(close).toHaveBeenCalledOnce());
});

it('does not replay an uncertain mutation and discards queued writes after failure', async () => {
  const { socket, ready, request, close } = fixture(); ready();
  request.mockRejectedValueOnce(new Error('response lost'));
  socket.onclose = vi.fn(); socket.send('{}'); socket.send('{}');
  await vi.waitFor(() => expect(socket.onclose).toHaveBeenCalledWith({ code: 1006 }));
  expect(request).toHaveBeenCalledOnce(); expect(close).toHaveBeenCalledOnce();
  expect(socket.bufferedAmount).toBe(0);
});

it('bounds queued writes and incomplete receive lifetime', async () => {
  vi.useFakeTimers();
  const { socket, ready, frame } = fixture(); ready();
  for (let index = 0; index < 64; index++) socket.send('{}');
  expect(() => socket.send('{}')).toThrow();
  frame({ type: 'chunk', offset: 0, total: 2, data: 'eA==' });
  await vi.advanceTimersByTimeAsync(20_000);
  expect(socket.readyState).toBe(3);
});

it('cleans up a host channel that finishes opening after the owner closes', async () => {
  let resolve!: (channel: HostedChannel<null>) => void;
  vi.mocked(openHostedChannel).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  const socket = new HostedLoungeSocket(identity, 'messages'); sockets.push(socket); socket.close();
  const close = vi.fn(async () => {});
  resolve({ result: null, close, request: async <T,>() => undefined as T });
  await vi.waitFor(() => expect(close).toHaveBeenCalled());
  expect(socket.readyState).toBe(3);
});
