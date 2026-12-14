import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { queueTextPreview, type QueueDraft, type QueueMessage } from '../../../shared/remote-chat/queue';
import type { CliRequest, ExternalEngine } from '../../../shared/cli-gui/types';

type Send = Extract<CliRequest, { action: 'send' }>;
type Action = Extract<CliRequest, { action: 'queue' }>;
type Target = { engine: ExternalEngine; id: string };
const digest = (id: string) => createHash('sha256').update(id).digest('hex');

interface Queue {
  folder: string;
  items: QueueMessage[];
  held: boolean;
}

async function store(path: string, value: unknown) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

/** The worker serializes mutations with sends and switches. Keep full drafts off the history transport. */
export class CliQueues {
  private readonly queues = new Map<string, Promise<Queue>>();
  constructor(private readonly root: string) {}

  private queue({ engine, id }: Target) {
    const key = engine + ':' + id;
    let queue = this.queues.get(key);
    if (!queue) {
      queue = this.restore(join(this.root, 'queues', digest(key))).catch(error => {
        this.queues.delete(key);
        throw error;
      });
      this.queues.set(key, queue);
    }
    return queue;
  }

  private async restore(folder: string): Promise<Queue> {
    try {
      const items: QueueMessage[] = JSON.parse(await readFile(join(folder, 'pending.json'), 'utf8'));
      // A crash after dispatch might have lost the acknowledgement. Require an explicit review after restart.
      return { folder, held: true, items: items.map(item => item.busy
        ? { ...item, busy: false, error: 'client.cliGui.requestFailed' } : item) };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { folder, items: [], held: false };
      throw error;
    }
  }

  private async update(queue: Queue, items: QueueMessage[]) {
    await store(join(queue.folder, 'pending.json'), items);
    queue.items = items;
    if (!items.length) queue.held = false;
  }

  async items(target: Target) { return (await this.queue(target)).items; }
  async hold(target: Target) { (await this.queue(target)).held = true; }
  async pending(target: Target) {
    const queue = await this.queue(target);
    return !queue.held && queue.items.length > 0;
  }

  async add(request: Send) {
    const queue = await this.queue(request);
    if (queue.items.some(item => item.id === request.messageId)) return;
    if (request.context || queue.items.length >= 100) throw new Error('client.cliGui.busy');
    const item = { id: request.messageId, text: queueTextPreview(request.text), busy: false,
      imageCount: request.images?.length ?? 0, attachmentCount: request.attachments?.length ?? 0 };
    await mkdir(queue.folder, { recursive: true });
    await store(join(queue.folder, digest(item.id) + '.json'), request);
    if (!queue.items.length) queue.held = false;
    await this.update(queue, [...queue.items, item]);
  }

  private async message(queue: Queue, target: Target, id: string) {
    const message: Send = JSON.parse(await readFile(join(queue.folder, digest(id) + '.json'), 'utf8'));
    if (message.messageId !== id || message.engine !== target.engine || message.id !== target.id
      || message.action !== 'send' || message.context) throw new Error('client.cliGui.invalidRequest');
    return message;
  }

  private async remove(queue: Queue, id: string) {
    await this.update(queue, queue.items.filter(item => item.id !== id));
    await unlink(join(queue.folder, digest(id) + '.json')).catch(() => {});
  }

  async edit(request: Action): Promise<QueueDraft | undefined> {
    const queue = await this.queue(request);
    if (request.command === 'queueFlush') { queue.held = false; return; }
    const index = queue.items.findIndex(item => item.id === request.messageId);
    const item = queue.items[index];
    if (!item || item.busy) throw new Error('client.cliGui.busy');
    if (request.command === 'queueRemove' || request.command === 'queueTake') {
      const draft = request.command === 'queueTake' ? await this.message(queue, request, item.id) : undefined;
      await this.remove(queue, item.id);
      return draft && { text: draft.text, images: draft.images ?? [], skills: [], attachments: draft.attachments };
    }
    if (request.command !== 'queueMoveUp' && request.command !== 'queueMoveDown') {
      throw new Error('client.cliGui.invalidRequest');
    }
    const neighbor = index + (request.command === 'queueMoveUp' ? -1 : 1);
    const items = [...queue.items];
    if (!items[neighbor] || items[neighbor].busy) return;
    [items[index], items[neighbor]] = [items[neighbor], items[index]];
    await this.update(queue, items);
  }

  async dispatch(target: Target, send: (input: Send) => Promise<void>, messageId?: string) {
    const queue = await this.queue(target);
    const item = messageId ? queue.items.find(value => value.id === messageId) : queue.items[0];
    if (!item || item.busy) throw new Error('client.cliGui.busy');
    const mark = (busy: boolean, error?: string) => this.update(queue,
      queue.items.map(value => value.id === item.id ? { ...value, busy, error } : value));
    // Persist the claim before calling the SDK. Delivery failures are never retried on a timer.
    await mark(true);
    try {
      await send(await this.message(queue, target, item.id));
      await this.remove(queue, item.id);
    } catch (error) {
      queue.held = true;
      await mark(false, 'client.cliGui.requestFailed');
      throw error;
    }
  }
}
