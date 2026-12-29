// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { DEFAULT_CHAT_POLICY, MIB, checkDownloadSize, checkFileUploadSize, getChatPolicy,
  imagePreviewByteLimit, setChatConnectionMode, setChatPolicy, textPreviewByteLimit, videoByteLimit }
  from '../../../../shared/remote-chat/policy';
import { Assembler, chunks } from '../../../../shared/remote-chat/framing';
import { MAX_CHAT_IMAGE_CHARS, validateChatImages } from '../../../../shared/remote-chat/attachments';
import { ChatOperations } from './operations';
import { guiApi } from '../../../../shared/conversation/api';
import { pickChatImages } from '../../../../shared/remote-chat/views/pickChatImages';
import { ReliableDelivery } from '../../../../shared/remote-chat/delivery';
import { compressChatImage } from '../../../../shared/remote-chat/compressImage';

vi.mock('../pages/codexGui/composerBridge', () => ({ guiComposer: {
  validateSend: async () => ({ model: 'model', effort: 'high', access: 'workspace-write' }),
} }));
vi.mock('../../../../shared/conversation/api', () => ({ guiApi: { request: vi.fn(), connect: vi.fn() } }));
afterEach(() => { setChatConnectionMode('offline'); setChatPolicy(DEFAULT_CHAT_POLICY); vi.resetAllMocks(); });

it('removes transfer caps on P2P and reapplies updated Relay settings on fallback and disconnect', () => {
  setChatConnectionMode('direct');
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, fileUploadMaxMb: 1, fileDownloadMaxMb: 1 });
  expect(imagePreviewByteLimit()).toBe(Number.MAX_SAFE_INTEGER);
  expect(textPreviewByteLimit()).toBe(Number.MAX_SAFE_INTEGER);
  expect(videoByteLimit()).toBe(Number.MAX_SAFE_INTEGER);
  expect(getChatPolicy().imageMaxEdge).toBe(Number.MAX_SAFE_INTEGER);
  expect(getChatPolicy().historyPageSize).toBe(DEFAULT_CHAT_POLICY.historyPageSize);
  expect(() => checkFileUploadSize(1000 * MIB)).not.toThrow();
  expect(() => checkDownloadSize(1000 * MIB)).not.toThrow();
  for (const mode of ['relay', 'offline'] as const) {
    setChatConnectionMode(mode);
    expect(() => checkFileUploadSize(2 * MIB)).toThrow('1 MB');
    expect(() => checkDownloadSize(2 * MIB)).toThrow('1 MB');
  }
});

it('transfers a large P2P message through fallback while new Relay messages remain bounded', () => {
  const message = { kind: 'response' as const, id: 'large', data: 'x'.repeat(9 * MIB) };
  const frames = chunks(message, 'large', 'direct');
  const assembler = new Assembler();
  expect(assembler.accept(frames.next().value!, 'direct')).toBeNull();
  let result = null;
  for (const frame of frames) result = assembler.accept(frame, 'relay');
  expect(result).toEqual(message);
  expect(() => chunks(message, 'relay', 'relay').next()).toThrow('过大');
});

it('retains the received path when a P2P fragment waits for an earlier Relay fragment', () => {
  const accept = vi.fn();
  const delivery = new ReliableDelivery({ send: () => true, accept });
  delivery.accept({ kind: 'data', sequence: 2, text: 'large direct fragment' }, vi.fn(), 'direct');
  expect(accept).not.toHaveBeenCalled();
  delivery.accept({ kind: 'data', sequence: 1, text: 'earlier relay fragment' }, vi.fn(), 'relay');
  expect(accept).toHaveBeenNthCalledWith(1, 'earlier relay fragment', 'relay');
  expect(accept).toHaveBeenNthCalledWith(2, 'large direct fragment', 'direct');
});

it('enforces the actual transport on side images and drops the sender’s working directory', async () => {
  const host = new ChatOperations();
  const request = (mode: 'direct' | 'relay', image: string) => host.execute({
    kind: 'request', method: 'request', id: 'side-' + mode + image.length,
    body: { operation: 'sideChat', action: 'send', threadId: 'main', sideId: 'child', text: '',
      transferMode: mode === 'direct' ? 'relay' : 'direct', images: [image], cwd: '/other', localTools: true },
  }, mode);
  const image = 'data:image/png;base64,' + 'A'.repeat(MAX_CHAT_IMAGE_CHARS);
  try {
    vi.mocked(guiApi.request).mockResolvedValue({ turn: { id: 't', status: 'inProgress', items: [] } });
    expect((await request('relay', image)).error).toBeTruthy();
    expect((await request('direct', '/private.png')).error).toBeTruthy();
    expect(guiApi.request).not.toHaveBeenCalled();
    for (const mode of ['direct', 'relay'] as const) {
      const source = mode === 'direct' ? image : 'data:image/png;base64,iVBORw0KGgo=';
      expect((await request(mode, source)).error).toBeUndefined();
      const call = vi.mocked(guiApi.request).mock.lastCall?.[0];
      expect(call).toMatchObject({ action: 'send', sideId: 'child', transferMode: mode, localTools: true });
      expect(call).not.toHaveProperty('cwd');
    }
  } finally { host.release(); }
});

it('isolates concurrent P2P and Relay previews on the same host', async () => {
  vi.mocked(guiApi.request).mockResolvedValue({ path: 'file.txt', text: 'contents' });
  const operations = new ChatOperations();
  const request = { kind: 'request' as const, method: 'request' as const,
    body: { operation: 'textPreview', threadId: 'chat', path: 'file.txt', maxBytes: Number.MAX_SAFE_INTEGER } };
  await Promise.all([operations.execute({ ...request, id: 'direct' }, 'direct'),
    operations.execute({ ...request, id: 'relay' }, 'relay')]);
  expect(guiApi.request).toHaveBeenNthCalledWith(1, { ...request.body, maxBytes: Number.MAX_SAFE_INTEGER });
  expect(guiApi.request).toHaveBeenNthCalledWith(2, { ...request.body, maxBytes: 2 * MIB });
});

it.each(['send', 'steer'])('uses the host connection for %s upload limits and ignores forged provenance', async (operation) => {
  vi.mocked(guiApi.request).mockImplementation(async request => request.operation === 'send'
    ? { turn: { id: 'turn', status: 'inProgress', items: [] } }
    : { thread: { id: 'chat', cwd: '', preview: '', updatedAt: 1, turns: [] } });
  const body = { operation, threadId: 'chat', turnId: 'turn', text: '', images: [], transferMode: 'direct',
    attachments: [{ kind: 'file', name: 'large.txt', path: '', data: Buffer.alloc(4 * MIB).toString('base64') }] };
  const operations = new ChatOperations();
  const request = { kind: 'request' as const, method: 'request' as const, body };
  expect((await operations.execute({ ...request, id: 'relay' }, 'relay')).error).toContain('2 MB');
  expect(guiApi.request).not.toHaveBeenCalled();
  expect((await operations.execute({ ...request, id: 'direct' }, 'direct')).error).toBeUndefined();
  expect(guiApi.request).toHaveBeenCalledWith(expect.objectContaining({ transferMode: 'direct' }));
});

it('keeps original web image bytes on P2P without applying the source, compression or envelope caps', async () => {
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, imageSourceMaxMb: 1 });
  setChatConnectionMode('direct');
  const file = new File([new Uint8Array(5 * MIB)], 'original.png', { type: 'image/png' });
  const [image] = await pickChatImages([file], 8);
  expect(image.url).toBe(`data:image/png;base64,${Buffer.alloc(5 * MIB).toString('base64')}`);
  expect(() => validateChatImages([image.url])).not.toThrow();
  setChatConnectionMode('relay');
  expect(() => validateChatImages([image.url])).toThrow('较大');
  await expect(pickChatImages([file], 8)).rejects.toThrow('1 MB');
});

it.each(['relay', 'direct'] as const)('corrects %s file metadata without changing the PNG payload', async mode => {
  setChatConnectionMode(mode);
  const bytes = Uint8Array.from('\x89PNG\r\n\x1a\noriginal-pixels', character => character.charCodeAt(0));
  const [image] = await pickChatImages([new File([bytes], 'photo.jpg', { type: 'image/jpeg' })], 8);
  expect(image.url).toBe(`data:image/png;base64,${Buffer.from(bytes).toString('base64')}`);
});

it('sends originals above the relay compression target and rejects those above the message limit', async () => {
  const bytes = new Uint8Array(64 * 1024);
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, imageTargetKb: 32 });
  const [image] = await pickChatImages([new File([bytes], 'photo.webp')], 1, 'relay');
  expect(image.url).toBe(`data:image/webp;base64,${Buffer.from(bytes).toString('base64')}`);
  const oversized = new File([new Uint8Array(5 * MIB)], 'large.png');
  await expect(pickChatImages([oversized], 1, 'relay')).rejects.toThrow('较大');
});

it('can prepare bounded CLI images without changing the active P2P policy', async () => {
  setChatConnectionMode('direct');
  setChatPolicy({ ...DEFAULT_CHAT_POLICY, imageSourceMaxMb: 1 });
  const file = new File([new Uint8Array(2 * MIB)], 'photo.png', { type: 'image/png' });
  await expect(pickChatImages([file], 8, 'relay')).rejects.toThrow('1 MB');
  const encode = vi.fn(async (_edge: number, quality: number) => ({ value: quality,
    bytes: quality > 0.5 ? 5 * MIB : 1024 }));
  expect(await compressChatImage(encode, getChatPolicy('relay'), 2 * MIB, 'relay')).toBe(0.5);
  expect(getChatPolicy().imageMaxEdge).toBe(Number.MAX_SAFE_INTEGER);
});
