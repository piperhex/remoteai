import { beforeEach, expect, it, vi } from 'vitest';
import { desktopSessionCrypto } from './sessionCipher';

const mocks = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: mocks.invoke }));
vi.mock('../../../../shared/platform/localBackend', () => ({ isDesktopApp: true }));
const create = () => desktopSessionCrypto.createSessionCipher!({ secret: new Uint8Array(32).fill(7),
  publicKey: '09'.repeat(32), sessionId: 'test', desktop: true });
beforeEach(() => {
  mocks.invoke.mockReset().mockImplementation(async (command: string, args: { operations?: unknown[] }) => {
    if (command === 'remote_chat_crypto_open') return 'native';
    if (command === 'remote_chat_crypto_batch') return args.operations!.map(() => 'ciphertext');
    return undefined;
  });
});

it('batches packet operations and keeps all plaintext crypto calls in the backend', async () => {
  const cipher = create();
  const packets = Array.from({ length: 65 }, (_, index) => cipher.encrypt(`packet-${index}`));
  expect(await Promise.all(packets)).toEqual(Array(65).fill('ciphertext'));
  const batches = mocks.invoke.mock.calls.filter(([command]) => command === 'remote_chat_crypto_batch');
  expect(batches.map(([, request]) => request.operations.length)).toEqual([32, 32, 1]);
  expect(batches[0][1].operations[0]).toEqual({ kind: 'encrypt', text: 'packet-0', compress: false });
  cipher.destroy();
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('remote_chat_crypto_close', { id: 'native' }));
});

it('rejects native failures without using a JS encryption fallback', async () => {
  mocks.invoke.mockRejectedValue(new Error('backend unavailable'));
  const cipher = create();
  await expect(cipher.encrypt('private message')).rejects.toThrow('backend unavailable');
  cipher.destroy();
});

it('submits direct plaintext batches without returning encrypted payloads through JS', async () => {
  const cipher = create(), target = { peer: 'peer', channel: 'channel', envelopes: 2 };
  await Promise.all([cipher.sendDirect!(target, 'first'), cipher.sendDirect!(target, 'second', true)]);
  expect(mocks.invoke).toHaveBeenCalledWith('remote_chat_crypto_batch', { id: 'native', operations: [
    { kind: 'send', target, text: 'first', compress: false },
    { kind: 'send', target, text: 'second', compress: true },
  ] });
  cipher.destroy();
});

it('keeps relay heartbeats and decryption live while a native direct write is blocked', async () => {
  let finish!: () => void;
  const blocked = new Promise<void>(resolve => { finish = resolve; });
  const direct: string[] = [];
  mocks.invoke.mockImplementation(async (command: string, args: { operations?: { kind: string; text: string }[] }) => {
    if (command === 'remote_chat_crypto_open') return 'native';
    if (command !== 'remote_chat_crypto_batch') return;
    const operations = args.operations!;
    if (operations.some(item => item.kind === 'send')) {
      direct.push(...operations.map(operation => operation.text));
      await blocked;
    }
    return operations.map(operation => operation.kind);
  });
  const cipher = create(), target = { peer: 'peer', channel: 'channel', envelopes: 0 };
  const send = cipher.sendDirect!(target, 'first');
  const relay = vi.fn();
  await vi.waitFor(() => expect(direct).toEqual(['first']));
  const next = cipher.sendDirect!(target, 'second');
  const heartbeat = Promise.all([cipher.encrypt('standby'), cipher.decrypt('reply')]).then(relay);
  try {
    await vi.waitFor(() => expect(relay).toHaveBeenCalledWith(['encrypt', 'decrypt']));
    expect(direct).toEqual(['first']);
  } finally {
    finish();
    await Promise.all([send, next, heartbeat]);
    cipher.destroy();
  }
  expect(direct).toEqual(['first', 'second']);
});

it('submits a second peer while the first is waiting for SCTP capacity', async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const traffic: string[] = [];
  mocks.invoke.mockImplementation(async (command, args) => {
    if (command === 'remote_chat_crypto_open') return 'native';
    if (command !== 'remote_chat_crypto_batch') return;
    const peer = args.operations[0].target.peer;
    traffic.push(peer);
    if (peer === 'first') await blocked;
    return [null];
  });
  const cipher = create();
  const target = { peer: 'first', channel: 'channel', envelopes: 1 };
  const pending = cipher.sendDirect!(target, 'one');
  try {
    await vi.waitFor(() => expect(traffic).toEqual(['first']));
    const done = vi.fn();
    const second = cipher.sendDirect!({ ...target, peer: 'second' }, 'two').then(done);
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    await second;
    expect(traffic).toEqual(['first', 'second']);
  } finally { release(); await pending; cipher.destroy(); }
});

it('coalesces packets arriving across microtasks while an IPC batch is in flight', async () => {
  let complete!: (result: string[]) => void;
  mocks.invoke.mockImplementation(async (command: string, args: { operations?: unknown[] }) => {
    if (command === 'remote_chat_crypto_open') return 'native';
    if (command !== 'remote_chat_crypto_batch') return;
    if (!complete) return new Promise<string[]>(resolve => { complete = resolve; });
    return args.operations!.map(() => 'ciphertext');
  });
  const cipher = create(), packets = [cipher.encrypt('first')];
  await vi.waitFor(() => expect(complete).toBeTypeOf('function'));
  for (let index = 0; index < 20; index++) {
    packets.push(cipher.encrypt(`later-${index}`));
    await Promise.resolve();
  }
  complete(['ciphertext']);
  await Promise.all(packets);
  const batches = mocks.invoke.mock.calls.filter(([command]) => command === 'remote_chat_crypto_batch');
  expect(batches.map(([, request]) => request.operations.length)).toEqual([1, 20]);
  cipher.destroy();
});

it('cleans up a session opened after cancellation and rejects queued plaintext', async () => {
  let opened!: (id: string) => void;
  mocks.invoke.mockImplementationOnce(() => new Promise(resolve => { opened = resolve; }));
  const cipher = create();
  const packet = expect(cipher.encrypt('queued')).rejects.toThrow('CHAT_PACKET_CODEC');
  const target = { peer: 'peer', channel: 'channel', envelopes: 0 };
  const direct = expect(cipher.sendDirect!(target, 'queued')).rejects.toThrow('CHAT_PACKET_CODEC');
  cipher.destroy(); opened('late');
  await Promise.all([packet, direct]);
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith('remote_chat_crypto_close', { id: 'late' }));
  expect(mocks.invoke.mock.calls.some(([command]) => command === 'remote_chat_crypto_batch')).toBe(false);
});
