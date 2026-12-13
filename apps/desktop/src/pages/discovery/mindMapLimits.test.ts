import { expect, it, vi } from 'vitest';
import { DEFAULT_CHAT_POLICY, parseChatPolicy } from '../../../../../shared/chat/chatPolicy';
import { DEFAULT_MAP_LIMITS, parseMapLimits } from '../../../../../shared/chat/mindMapLimits';
import { MapController } from '../../../../../shared/mind-map/controller';
import { checkPickedSize, pastedImage } from '../../../../../shared/mind-map/editorFiles';
import { editorLabels, fitsMapRequest, mapFiles, MiB, type MapTopic, type MapUpdate }
  from '../../../../../shared/mind-map/model';
import type { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import { translateMessage } from '../../../../../shared/localization/messages';

const small = { mindMapRequestMaxKiB: 1, mindMapNodeLimit: 2, mindMapAttachmentLimit: 1, mindMapAttachmentMaxMiB: 1 };
const large = { mindMapRequestMaxKiB: 1024, mindMapNodeLimit: 6000, mindMapAttachmentLimit: 512,
  mindMapAttachmentMaxMiB: 32 };
const file = { name: 'one', size: 1, mime: 'text/plain' };
const root = { id: 'root', topic: 'A' };

function fixture() {
  const local = new Map<string, string>(), files = new Map<string, Uint8Array>();
  let doc: MapTopic | null = null;
  const loadLimits = vi.fn<() => Promise<unknown>>(async () => small);
  const exchange = vi.fn(async (input: MapUpdate) => {
    if (input.document) doc = structuredClone(input.document);
    return { revision: 1, conflict: false, replicas: {}, document: doc };
  });
  function create(scope = 'account1') {
    return new MapController({
      scope, device: 'desktop', root: 'A', loadLimits, exchange, peers: {} as LoungeAttachmentManager,
      read: key => local.get(key) ?? null, write: (key, text) => local.set(key, text),
      assets: { read: async hash => files.get(hash), has: async hash => files.has(hash),
        write: async (hash, bytes) => { files.set(hash, bytes); } },
    });
  }
  return { loadLimits, exchange, create, files, local };
}

it('refreshes once per entry before uploading, with no polling on edits, sheet changes or manual sync', async () => {
  const { create, exchange, loadLimits } = fixture();
  const controller = create();
  controller.editBook({ sheets: [root, { ...root, id: 'second' }].map(topic => ({
    root: topic, name: topic.id, layout: 'left',
  })) }, 'root');
  await Promise.all([controller.open(), controller.open()]);
  expect(loadLimits).toHaveBeenCalledTimes(1);
  expect(controller.state.status).toBe('tooLarge');
  expect(exchange).not.toHaveBeenCalled();
  controller.activate('second');
  await controller.refresh();
  await controller.sync();
  expect(loadLimits).toHaveBeenCalledTimes(1);
  controller.close();
  loadLimits.mockResolvedValueOnce(large);
  await controller.open();
  expect(loadLimits).toHaveBeenCalledTimes(2);
  expect(exchange.mock.calls[0][0].document?.id).toBe('remoteai_workbook_v2');
  expect(controller.state.status).toBe('synced');
});

it('fetches a new policy on rapid re-entry and discards any late response from the closed editor', async () => {
  const { create, loadLimits } = fixture();
  const controller = create();
  let finish!: (value: unknown) => void;
  loadLimits.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  loadLimits.mockResolvedValueOnce(large);
  const first = controller.open();
  await Promise.resolve();
  controller.close();
  await Promise.all([first, controller.open()]);
  finish(small);
  await Promise.resolve();
  expect(loadLimits).toHaveBeenCalledTimes(2);
  expect(controller.limits).toEqual(large);
  expect(create().limits).toEqual(large);
});

it('retains only the last complete limits per account and tolerates corrupt or unavailable storage', async () => {
  const { create, local, loadLimits } = fixture();
  await create().open();
  expect(create('account2').limits).toEqual(DEFAULT_MAP_LIMITS);
  for (const response of [null, { ...large, mindMapRequestMaxKiB: 0 }, {}, { mindMapNodeLimit: 2 }]) {
    loadLimits.mockResolvedValueOnce(response);
    const controller = create();
    await controller.open();
    expect(controller.limits).toEqual(small);
  }
  loadLimits.mockRejectedValueOnce(new Error('offline'));
  const offline = create();
  await offline.open();
  expect(offline.limits).toEqual(small);
  local.set('remoteai.mind-map.v1:account1:limits', '{');
  expect(create().limits).toEqual(DEFAULT_MAP_LIMITS);
  const limitedStorage = create();
  const write = limitedStorage.options.write;
  limitedStorage.options.write = (key, text) => {
    if (key.endsWith(':limits')) throw new Error('no space');
    write(key, text);
  };
  await limitedStorage.open();
  expect(limitedStorage.fileLimit).toBe(MiB);
  expect(limitedStorage.state.status).toBe('synced');
});

it('bounds a stalled settings request and ignores its late result', async () => {
  vi.useFakeTimers();
  try {
    const { create, loadLimits } = fixture();
    let finish!: (value: unknown) => void;
    loadLimits.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const controller = create();
    const opening = controller.open();
    await vi.advanceTimersByTimeAsync(5100);
    await opening;
    finish(small);
    await vi.advanceTimersByTimeAsync(1);
    expect(controller.state.status).toBe('synced');
    expect(controller.limits).toEqual(DEFAULT_MAP_LIMITS);
  } finally { vi.useRealTimers(); }
});

it('counts distinct hashes across sheets, checks attachment bytes and keeps files readable after lowering limits',
  async () => {
    const { create, files, loadLimits } = fixture();
    const controller = create();
    loadLimits.mockResolvedValueOnce({ ...small, mindMapNodeLimit: 20 });
    await controller.open();
    controller.editBook({ sheets: [root, { ...root, id: 'second' }].map(topic => ({
      root: topic, name: topic.id, layout: 'left',
    })) }, 'root');
    await controller.attach('root', file, new Uint8Array([1]));
    await controller.attach('second', { ...file, name: 'renamed' }, new Uint8Array([1]));
    expect(files.size).toBe(1);
    await expect(controller.attach('second', file, new Uint8Array([2]))).rejects.toThrow('attachmentLimit');
    await expect(controller.attach('second', file, new Uint8Array(MiB + 1))).rejects.toThrow('mindMap.limit');
    expect(files.size).toBe(1);
    await controller.sync();
    loadLimits.mockResolvedValueOnce(large);
    await controller.open();
    await controller.attach('second', file, new Uint8Array(MiB + 1));
    await controller.sync();
    const restored = create();
    await restored.open();
    expect(mapFiles(restored.tree).size).toBe(2);
    expect(restored.state.have).toHaveLength(2);
    expect(restored.state.status).toBe('synced');
  });

it('applies UTF-8, node, reference and file limits independently, including increases above old defaults', () => {
  const input = { revision: 0, device: 'test' };
  const fits = (document: MapTopic) => fitsMapRequest({ ...input, document }, small);
  expect(fits({ ...root, topic: '汉'.repeat(350) })).toBe(false);
  expect(fits({ ...root, children: [{ ...root, id: '1' }] })).toBe(true);
  expect(fits({ ...root, children: ['1', '2'].map(id => ({ ...root, id })) })).toBe(false);
  const ref = { ...file, hash: 'a'.repeat(64), size: MiB };
  expect(fits({ ...root, files: [ref, ref] })).toBe(true);
  expect(fits({ ...root, files: [ref, { ...ref, hash: 'b'.repeat(64) }] })).toBe(false);
  expect(fits({ ...root, files: [{ ...ref, size: MiB + 1 }] })).toBe(false);
  const document = { ...root, children: Array.from({ length: 4500 }, (_, i) => ({
    id: String(i), topic: 'a'.repeat(100),
  })), files: Array.from({ length: 300 }, (_, i) => ({
    ...ref, size: 17 * MiB, hash: i.toString(16).padStart(64, '0'),
  })) };
  expect(fitsMapRequest({ ...input, document })).toBe(false);
  expect(fitsMapRequest({ ...input, document }, large)).toBe(true);
});

it('keeps archive handling independent and shows the cached attachment limits in every language', () => {
  expect(() => checkPickedSize('xmind', 3 * MiB, MiB)).not.toThrow();
  expect(() => checkPickedSize('audio', 3 * MiB, MiB)).toThrow('mindMap.limit');
  expect(() => pastedImage('iVBORw0KGgo=', 7)).toThrow('mindMap.limit');
  for (const language of ['zh', 'en', 'ja', 'ru'] as const) {
    const labels = editorLabels(key => translateMessage(language, key as 'client.mindMap.limit'), large);
    expect(labels.limit).toContain('32');
    expect(labels.attachmentLimit).toContain('512');
  }
});

it('defaults legacy chat policies but rejects invalid or incomplete configuration responses', () => {
  const legacy: Record<string, unknown> = { ...DEFAULT_CHAT_POLICY };
  for (const key of Object.keys(small)) delete legacy[key];
  expect(parseChatPolicy(legacy)).toMatchObject(DEFAULT_MAP_LIMITS);
  expect(parseMapLimits(legacy)).toBeUndefined();
  for (const value of [0, 1.2, 65, '32', null]) {
    const policy = { ...DEFAULT_CHAT_POLICY, mindMapAttachmentMaxMiB: value };
    expect(parseMapLimits(policy)).toBeUndefined();
    expect(() => parseChatPolicy(policy)).toThrow();
  }
});
