import { expect, it, vi } from 'vitest';
import { fromByteArray } from 'base64-js';
import { AttachmentExchange, validMapThumbnail } from '../../../../../shared/lounge/attachmentExchange';
import { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import { ATTACHMENT_CHUNK_BYTES, type AttachmentSource } from '../../../../../shared/lounge/attachments';
import { handleEditor, type EditorActions } from '../../../../../shared/mind-map/bridge';
import { MapController } from '../../../../../shared/mind-map/controller';
import { digest, bindMapAssets, peerFile } from '../../../../../shared/mind-map/transfer';
import { type MapFile, type MapUpdate, type MapAssets } from '../../../../../shared/mind-map/model';
import { editorLabels } from '../../../../../shared/mind-map/model';
import { translateMessage } from '../../../../../shared/localization/messages';

const original = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 1, 2, 3);
const file: MapFile = { hash: digest(original), name: 'example.png', mime: 'image/png', size: original.length };
const thumbnail = 'data:image/png;base64,iVBORw0KGgo=';
const id = 'root';
const tree = { id, topic: 'A', files: [file] };

function assets() {
  const files = new Map<string, Uint8Array>();
  const small = new Map<string, string>();
  return {
    read: async hash => files.get(hash),
    has: async hash => files.has(hash),
    write: async (hash, bytes) => { files.set(hash, bytes); },
    thumbnails: {
      create: vi.fn(async () => thumbnail),
      read: async hash => small.get(hash),
      write: async (hash, url) => { small.set(hash, url); },
    },
  } satisfies MapAssets;
}

function fixture() {
  const peers = new LoungeAttachmentManager({ randomId: () => 'device' });
  const store = assets();
  const exchange = vi.fn(async (_: MapUpdate) => ({ document: tree, replicas: {}, revision: 1, conflict: false }));
  const create = () => new MapController({
    scope: 'test', device: 'phone', root: 'A', read: () => null, write: () => {}, exchange, peers, assets: store,
  });
  return { controller: create(), peers, exchange, store, create };
}

function pair(fileId: string, source: AttachmentSource) {
  const sender = new AttachmentExchange({ fileId, source: () => source, send: async message => {
    receiver.receive(message);
  } });
  const receiver = new AttachmentExchange({ fileId, source: () => undefined, send: async message => {
    sender.receive(message);
  } });
  return receiver;
}

it('separates small images from originals and advertises the complete file only after verification', async () => {
  const { controller, peers, exchange, store, create } = fixture();
  const preview = vi.spyOn(peers, 'mapThumbnail').mockResolvedValue(thumbnail);
  const download = vi.spyOn(peers, 'download').mockImplementation(async (_, sink, options) => {
    const data = fromByteArray(original);
    await sink.write(data);
    options?.progress?.(1);
    return sink.finish();
  });
  await controller.open();
  await controller.refresh();
  expect(controller.state.status).toBe('synced');
  expect(await controller.images.thumbnail(file)).toBe(thumbnail);
  expect(await store.has(file.hash)).toBe(false);
  expect(await create().images.thumbnail(file)).toBe(thumbnail);
  expect(preview).toHaveBeenCalledOnce();
  expect(download).not.toHaveBeenCalled();
  expect(exchange.mock.calls.every(([input]) => !input.have?.length)).toBe(true);
  const onProgress = vi.fn();
  const results = await Promise.all([
    controller.images.original(file, { onProgress }), controller.images.original(file),
  ]);
  expect(download).toHaveBeenCalledOnce();
  expect(onProgress).toHaveBeenCalledWith(expect.objectContaining({ received: file.size, total: file.size }));
  expect(results[0].bytes).toEqual(original);
  expect(results[1].mime).toBe('image/png');
  expect(await store.read(file.hash)).toEqual(original);
  expect(controller.state.have).toEqual([file.hash]);
  expect(exchange.mock.calls.at(-1)?.[0]).toEqual({ device: 'phone', revision: 1, have: [file.hash] });
  controller.close();
  expect((await create().images.original(file)).bytes).toEqual(original);
  expect(download).toHaveBeenCalledOnce();
});

it('allows an unavailable or corrupt original to be requested again without publishing partial bytes', async () => {
  const { controller, peers, store } = fixture();
  const download = vi.spyOn(peers, 'download').mockRejectedValueOnce(new Error('offline'))
    .mockImplementationOnce(async (_, sink) => {
      await sink.write(fromByteArray(original.slice().reverse()));
      return sink.finish();
    }).mockImplementationOnce(async (_, sink) => {
      await sink.write(fromByteArray(original));
      return sink.finish();
    });
  await controller.open();
  await expect(controller.images.original(file)).rejects.toThrow('offline');
  await expect(controller.images.original(file)).rejects.toThrow('mindMap.invalid');
  expect(await store.has(file.hash)).toBe(false);
  expect(controller.state.have).toEqual([]);
  expect((await controller.images.original(file)).bytes).toEqual(original);
  expect(download).toHaveBeenCalledTimes(3);
});

it('cancels the pending thumbnail when the user requests an original and stops transfers on exit', async () => {
  const { controller, peers } = fixture();
  const thumbnailRequest = vi.spyOn(peers, 'mapThumbnail').mockImplementation((_, signal) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('cancelled')))));
  const fullRequest = vi.spyOn(peers, 'download').mockImplementation((_, __, options) =>
    new Promise((_, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('closed')))));
  const small = expect(controller.images.thumbnail(file)).rejects.toThrow('cancelled');
  await vi.waitFor(() => expect(thumbnailRequest).toHaveBeenCalledOnce());
  const full = expect(controller.images.original(file)).rejects.toThrow('closed');
  await small;
  await vi.waitFor(() => expect(fullRequest).toHaveBeenCalledOnce());
  controller.close();
  await full;
  expect(controller.state.have).toEqual([]);
});

it('authorizes image operations against the stored topic and file instead of message metadata', async () => {
  const { controller } = fixture();
  await controller.open();
  const viewImage = vi.fn();
  const actions: EditorActions = {
    viewImage, ready() {}, back() {}, pick() {}, send() {}, thumbnail: async () => null,
    open: async () => {}, download: async () => {}, link: async () => {}, copy: async () => {},
    voice: { start: async () => {}, stop() {}, cancel() {} },
  };
  const request = { ...file, id, type: 'viewImage' };
  for (const patch of [{ name: 'test.png' }, { id: 'none' }, { hash: 'b'.repeat(64) }]) {
    await handleEditor(controller, { ...request, ...patch }, actions);
  }
  expect(viewImage).not.toHaveBeenCalled();
  await handleEditor(controller, { ...request, mime: 'text/plain', size: 0 }, actions);
  expect(viewImage).toHaveBeenCalledWith(id, file);
  for (const locale of ['zh', 'en', 'ja', 'ru'] as const) {
    const keys = editorLabels(key => translateMessage(locale, key as 'client.mindMap.title'));
    expect([keys.viewImage, keys.removeImage].every(value => value && !value.startsWith('client.'))).toBe(true);
  }
});

it('serves bounded thumbnails over the existing account file exchange without reading original chunks', async () => {
  const peer = new LoungeAttachmentManager({ randomId: () => 'device' });
  const binding = vi.spyOn(peer, 'bindMapSource');
  const store = assets();
  await store.write(file.hash, original);
  const unbind = bindMapAssets(peer, store);
  const fileId = peerFile(file).id;
  const source = (await binding.mock.calls[0][0](fileId))!;
  const read = vi.spyOn(source, 'read');
  const connection = pair(fileId, source);
  expect(await connection.mapThumbnail()).toBe(thumbnail);
  expect(await connection.mapThumbnail()).toBe(thumbnail);
  expect(store.thumbnails.create).toHaveBeenCalledOnce();
  expect(read).not.toHaveBeenCalled();
  expect(await connection.read(0, file.size)).toEqual(fromByteArray(original));
  await expect(pair('another-file', source).mapThumbnail()).rejects.toThrow();
  await expect(pair(fileId, { ...source, mapThumbnail: undefined }).mapThumbnail()).rejects.toThrow();
  for (const bad of ['https://example.test/image', 'data:image/svg+xml;base64,AAAA',
    'data:image/png;base64,AAAA', 'data:image/jpeg;base64,iVBORw0KGgo=', 'data:image/png;base64,iVBORw0KGgo',
    'data:image/png;base64,' + 'A'.repeat(ATTACHMENT_CHUNK_BYTES * 2)]) {
    expect(validMapThumbnail(bad)).toBe(false);
  }
  connection.close();
  unbind();
});
