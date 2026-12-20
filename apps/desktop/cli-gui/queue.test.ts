import { afterEach, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { CliQueues } from './queue';

const folders: string[] = [];
const target = { engine: 'gemini', id: 'agent' } as const;
const draft = { ...target, action: 'send', text: 'A', messageId: 'first', model: 'gemini',
  images: ['data:image/png;base64,aGVsbG8='], enqueue: true } as const;
const send = { ...draft, images: [...draft.images] };
const queue = { ...target, action: 'queue' } as const;
async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'agenthub-queue-'));
  folders.push(root);
  const storage = new CliQueues(root);
  await storage.add(send);
  return { root, storage };
}
afterEach(async () => {
  for (const directory of folders.splice(0)) {
    expect(relative(tmpdir(), directory)).toMatch(/^agenthub-queue-[^\\/]+$/);
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps full drafts out of queue previews and supports per-session reorder, edit and discard', async () => {
  const { storage } = await setup();
  await storage.add(send);
  await storage.add({ ...send, text: 'B', messageId: 'second' });
  await storage.edit({ ...queue, command: 'queueMoveUp', messageId: 'second' });
  expect((await storage.items(target)).map(item => item.text)).toEqual(['B', 'A']);
  expect(JSON.stringify(await storage.items(target))).not.toContain('base64');
  expect(await storage.items({ ...target, engine: 'claude' })).toEqual([]);
  expect(await storage.edit({ ...queue, command: 'queueTake', messageId: 'first' }))
    .toMatchObject({ text: 'A', images: send.images, skills: [] });
  await storage.edit({ ...queue, command: 'queueRemove', messageId: 'second' });
  expect(await storage.pending(target)).toBe(false);
  await expect(storage.add({ ...send, context: 'hidden' })).rejects.toThrow('busy');
});

it('persists the claim, holds failures and avoids replaying uncertain sends after restart', async () => {
  const { storage, root } = await setup();
  const deliver = vi.fn(async () => {
    const during = new CliQueues(root);
    expect(await during.pending(target)).toBe(false);
    expect((await during.items(target))[0]).toMatchObject({ busy: false, error: 'client.cliGui.requestFailed' });
    throw new Error('confirmation lost');
  });
  await expect(storage.dispatch(target, deliver)).rejects.toThrow('confirmation lost');
  expect(deliver).toHaveBeenCalledTimes(1);
  expect(await storage.pending(target)).toBe(false);
  const restored = new CliQueues(root);
  expect(await restored.pending(target)).toBe(false);
  expect((await restored.items(target))[0].id).toBe('first');
  expect(await restored.edit({ ...queue, messageId: 'first', command: 'queueTake' })).toMatchObject({ text: 'A' });
  expect(await restored.items(target)).toEqual([]);
});

it('resumes explicitly held messages in chronological order only after a flush', async () => {
  const { storage } = await setup();
  await storage.hold(target);
  await storage.add({ ...send, text: 'B', messageId: 'second' });
  expect(await storage.pending(target)).toBe(false);
  await storage.edit({ ...queue, command: 'queueFlush' });
  expect(await storage.pending(target)).toBe(true);
  const deliver = vi.fn(async () => {});
  await storage.dispatch(target, deliver);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(send);
  expect((await storage.items(target)).map(item => item.text)).toEqual(['B']);
});

it('keeps the host-provided phone context private and restores it on queued delivery', async () => {
  const { storage, root } = await setup();
  const phone = { deviceId: 'android-a', name: 'Pixel 9' };
  const request = { ...send, id: 'phone-agent', phone, phoneContext: 'remote-computer://android-a' };
  await storage.add(request);
  const restored = new CliQueues(root);
  const preview = await restored.items(request);
  expect(preview[0].text).toBe(send.text);
  expect(JSON.stringify(preview)).not.toContain(phone.deviceId);
  await restored.edit({ ...queue, id: request.id, command: 'queueFlush' });
  const deliver = vi.fn(async () => {});
  await restored.dispatch(request, deliver);
  expect(deliver).toHaveBeenCalledExactlyOnceWith(request);
});
