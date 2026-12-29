// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { guiApi } from '../../../../shared/conversation/api';
import { testModels } from '../../../../shared/conversation/testing/models';
import type { QueuedMessage, Thread } from '../../../../shared/conversation/types';
import { GuiController } from '../pages/codexGui/controller';
import type { QueueSnapshot, QueueStorage } from '../pages/codexGui/queueJournal';
import { RemoteQueue } from './queue';

vi.mock('../../../../shared/conversation/api', () => ({ guiApi: {
  connect: vi.fn(), request: vi.fn(), subscribe: vi.fn(),
} }));
const thread: Thread = { id: 'target', cwd: '', preview: '', updatedAt: 1, turns: [] };
const message: QueuedMessage = { id: 'one', text: 'quoted answer', images: [], skills: [],
  model: 'gpt-test', effort: 'high', access: 'read-only', needsReview: true };
const clients: GuiController[] = [];
let disk: QueueSnapshot;
let storage: QueueStorage;
const sends = () => vi.mocked(guiApi.request).mock.calls.filter(([body]) =>
  ['sendBatch', 'steer'].includes(body.operation));

async function client() {
  const controller = new GuiController(storage);
  clients.push(controller);
  controller.setWorkspaceBusy(true);
  await controller.connect(); await controller.select(thread.id);
  return { controller, remote: new RemoteQueue(() => controller) };
}

beforeEach(() => {
  vi.resetAllMocks(); localStorage.clear();
  disk = { revision: 0, threads: { target: [structuredClone(message)] } };
  storage = {
    read: async () => structuredClone(disk),
    save: async snapshot => {
      if (snapshot.revision !== disk.revision) throw new Error('conflict');
      disk = structuredClone({ ...snapshot, revision: disk.revision + 1 });
      return structuredClone(disk);
    },
  };
  vi.mocked(guiApi.connect).mockResolvedValue([]);
  vi.mocked(guiApi.subscribe).mockResolvedValue(() => {});
  vi.mocked(guiApi.request).mockImplementation(async request => {
    if (request.operation === 'models') return { data: testModels, nextCursor: null };
    if (request.operation === 'list') return { data: [], nextCursor: null };
    if (request.operation === 'read') return { thread: { ...structuredClone(thread), id: request.threadId } };
    if (request.operation === 'sendBatch') return { turn: { id: 'sent', status: 'inProgress', items: [] } };
    return { thread: structuredClone(thread) };
  });
});
afterEach(() => { clients.splice(0).forEach(client => client.dispose()); });

it('opens history from a readable legacy queue but requires a durable claim before sending', async () => {
  const pending = { ...message, clientId: 'receipt' };
  const legacy = { revision: 42, threads: { old: [], target: [pending] } };
  disk = structuredClone(legacy);
  const save = storage.save;
  storage.save = vi.fn(async () => { throw new Error('write unavailable'); });

  const { controller, remote } = await client();
  await controller.select('history');
  expect(guiApi.connect).toHaveBeenCalledOnce();
  expect(controller.getSnapshot()).toMatchObject({
    connection: 'ready', selected: 'history', conversations: { history: { thread: { id: 'history' } } },
  });
  expect(controller.getSnapshot().queued).toEqual({ target: [pending] });
  expect(storage.save).not.toHaveBeenCalled();

  controller.setWorkspaceBusy(false);
  const send = { operation: 'queueSendNow', threadId: thread.id, id: pending.id };
  await expect(remote.request(send)).rejects.toThrow('write unavailable');
  expect(storage.save).toHaveBeenCalledWith({ revision: legacy.revision,
    threads: { target: [expect.objectContaining({ id: pending.id, busy: true })] } });
  expect(sends()).toHaveLength(0);
  expect(disk).toEqual(legacy);
  expect(controller.getSnapshot().queued.target).toMatchObject([
    { id: pending.id, clientId: pending.clientId, text: pending.text, busy: false },
  ]);

  storage.save = save;
  await remote.request(send);
  expect(sends()).toHaveLength(1);
  expect(sends()[0][0]).toMatchObject({ threadId: thread.id, messages: [{ text: pending.text }] });
  expect(disk.threads).toEqual({});
});

it('queues a follow-up in a new thread after restoring 1000 drained threads and dispatches it only once', async () => {
  disk.threads = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`old-${i}`, []]));
  const { controller, remote } = await client();
  const request = { operation: 'queueEnqueue', threadId: thread.id, text: 'follow up', clientId: 'receipt' };
  const queued = await remote.request(request);
  expect(Object.keys(disk.threads)).toEqual([thread.id]);
  expect(disk.threads.target).toMatchObject([{ id: queued.threads.target[0].id, clientId: request.clientId }]);
  expect(sends()).toHaveLength(0);

  controller.setWorkspaceBusy(false);
  await vi.waitFor(() => expect(sends()).toHaveLength(1));
  await controller.queueJournal.saved();
  expect(disk.threads).toEqual({});
  expect((await remote.request({ operation: 'queueRead' })).threads).toEqual({});
  expect(sends().map(([body]) => body)).toMatchObject([{ operation: 'sendBatch', messages: [{ text: request.text }] }]);
});

for (const entry of ['local', 'desktop-remote', 'web'] as const) {
  it(`${entry} sends the retained message once after an unrelated window updates the queue`, async () => {
    const { controller, remote } = await client();
    disk = { revision: 1, threads: { ...disk.threads, other: [{ ...message, id: 'other' }] } };
    controller.setWorkspaceBusy(false);
    if (entry === 'local') await controller.queue.flush(thread.id, true);
    else await remote.request({ operation: 'queueSendNow', threadId: thread.id, id: message.id });
    await controller.queueJournal.saved();
    expect(sends()).toHaveLength(1);
    expect(sends()[0][0]).toMatchObject({ operation: 'sendBatch', messages: [{ text: message.text }] });
    expect(disk.threads.target).toBeUndefined();
    expect(disk.threads.other).toEqual([{ ...message, id: 'other' }]);
    expect(controller.getSnapshot().error).toBe('');
    if (entry !== 'local') expect((await remote.request({ operation: 'queueRead' })).threads.target).toBeUndefined();
  });
}

it('allows only one dispatch when two windows retry the same message concurrently', async () => {
  const first = await client(); const second = await client();
  first.controller.setWorkspaceBusy(false); second.controller.setWorkspaceBusy(false);
  await Promise.all([first.controller.queue.flush(thread.id, true),
    second.remote.request({ operation: 'queueSendNow', threadId: thread.id, id: message.id })]);
  await Promise.all(clients.map(client => client.queueJournal.saved()));
  expect(sends()).toHaveLength(1);
  expect(disk.threads.target).toBeUndefined();
  await second.controller.queueJournal.synchronize(disk.revision);
  expect(second.controller.getSnapshot().queued.target).toBeUndefined();
});

it('does not send a stale message removed in another window', async () => {
  const { controller, remote } = await client();
  disk = { revision: 1, threads: { target: [] } };
  controller.setWorkspaceBusy(false);
  await remote.request({ operation: 'queueSendNow', threadId: thread.id, id: message.id });
  expect(sends()).toHaveLength(0);
  expect(controller.getSnapshot().queued.target).toBeUndefined();
});

it('refreshes on reopening and keeps unsaved additions after a storage error', async () => {
  const { controller } = await client();
  const save = storage.save;
  storage.save = async () => { throw new Error('disk full'); };
  controller.queue.enqueue(thread.id, { text: 'unsaved', images: [], skills: [] });
  await expect(controller.queueJournal.saved()).rejects.toThrow('disk full');
  disk = { revision: 1, threads: { target: [] } };
  await controller.select(thread.id);
  expect(controller.getSnapshot().queued.target.map(item => item.text)).toEqual(['unsaved']);
  storage.save = save;
  controller.setWorkspaceBusy(false);
  await controller.queue.flush(thread.id, true);
  await vi.waitFor(() => expect(sends()).toHaveLength(1));
  expect(sends()[0][0]).toMatchObject({ messages: [{ text: 'unsaved' }] });
});

it('does not dispatch after an uncertain persistence response that another window may own', async () => {
  const { controller } = await client();
  const save = storage.save;
  let first = true;
  storage.save = async snapshot => {
    const result = await save(snapshot);
    if (first) { first = false; throw new Error('response lost'); }
    return result;
  };
  controller.setWorkspaceBusy(false);
  await controller.queue.flush(thread.id, true);
  expect(sends()).toHaveLength(0);
  expect(disk.threads.target[0]).toMatchObject({ text: message.text, busy: true });
});
