import { describe, expect, it, vi } from 'vitest';
import { PhoneThreads, targetAttachments } from '../../../../shared/conversation/phoneThreads';
import { chatPhones, chatStorageId, currentPhone } from '../../../../shared/remote-chat/devices';
import { directoryScope, readDirectoryQuery } from '../../../../shared/chat/directory/documents';
import { MAX_ATTACHMENTS } from '../../../../shared/conversation/attachmentTypes';
import { phoneTransport } from '../../../../shared/cli-gui/phoneTransport';
import type { CliRequest } from '../../../../shared/cli-gui/types';

const pixel = { deviceId: 'phone-1', name: 'Pixel', platform: 'Android', online: true };
const other = { ...pixel, deviceId: 'phone-2' };
const pc = { ...pixel, deviceId: 'pc', platform: 'Windows' };
const send = { operation: 'send', threadId: 'bound', text: 'status', images: [], access: 'workspace-write' } as const;
const reference = { kind: 'computer' as const, name: 'Pixel', path: 'remote-computer://phone-1' };
const start = async (id: string) => ({ thread: { id } });
const store = () => {
  const saved = new Map<string, string>();
  return { getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => { saved.set(key, value); } };
};

describe('host-owned phone chats', () => {
  it('scopes external engines through a handoff and blocks stale or offline delivery', async () => {
    const calls: CliRequest[] = [];
    let phone = pixel;
    const transport = phoneTransport({
      request: async <T>(value: CliRequest) => { calls.push(value); return {} as T; },
      subscribe: () => () => {},
    }, phone.deviceId, () => phone);
    const engine = 'gemini';
    const target = { deviceId: phone.deviceId, name: phone.name };
    await transport.request({ engine, action: 'syncList', archived: false, projects: true });
    await transport.request({ engine, action: 'create', model: 'model', cwd: '', backing: true });
    const message = { engine, action: 'send', text: 'hello', messageId: 'one', id: 'session' } as const;
    await transport.request({ ...message, context: 'handoff' });
    expect(calls).toMatchObject([{ phone: target }, { phone: target }, { phone: target, context: 'handoff' }]);
    phone = { ...phone, online: false };
    await transport.request({ engine, action: 'list', archived: true });
    expect(calls.at(-1)).toMatchObject({ phone: target });
    await expect(transport.request(message)).rejects.toThrow('client.phoneChat.offline');
    await expect(transport.request({ engine, action: 'queue', command: 'queueFlush', id: 'session' }))
      .rejects.toThrow('client.phoneChat.offline');
    phone = other;
    await expect(transport.request(message)).rejects.toThrow('client.phoneChat.changed');
    expect(calls).toHaveLength(4);
  });

  it('keeps two identically named phones, ordinary mentions and two operators distinct across restarts', async () => {
    const disk = store();
    const host = new PhoneThreads(() => disk);
    await host.create(pixel, () => start('bound'));
    await host.create(other, () => start('second'));
    const restored = new PhoneThreads(() => disk);
    const secondHost = new PhoneThreads(store);
    expect(restored.matches('bound', pixel.deviceId)).toBe(true);
    expect(restored.matches('bound', other.deviceId)).toBe(false);
    expect(restored.matches('bound')).toBe(false);
    expect(restored.matches('second', other.deviceId)).toBe(true);
    expect(secondHost.matches('bound')).toBe(true);
    const ordinary = { ...send, images: [], threadId: 'ordinary', attachments: [reference] };
    expect(restored.prepare(ordinary)).toBe(ordinary);
    expect(restored.matches('ordinary')).toBe(true);
    expect(chatStorageId(pc.deviceId, pixel)).not.toBe(chatStorageId(pc.deviceId, other));
    expect(chatStorageId('second-pc', pixel)).not.toBe(chatStorageId(pc.deviceId, pixel));
    expect(chatStorageId(pc.deviceId)).toBe(pc.deviceId);
  });

  it('binds before publishing a start event and keeps queues, steering and forks on target', async () => {
    const host = new PhoneThreads(store);
    const publish = vi.fn(() => expect(host.matches('bound', pixel.deviceId)).toBe(true));
    await host.create(pixel, async () => {
      host.announce({ method: 'thread/started', params: {} }, publish);
      expect(publish).not.toHaveBeenCalled();
      return start('bound');
    });
    expect(publish).toHaveBeenCalledOnce();
    await host.create(host.get('bound')!, () => start('fork'));
    const input = { ...send, images: [], skills: [], attachments: [reference, reference] };
    expect(host.prepare(input)).toMatchObject({ attachments: [reference] });
    expect(host.prepare({ ...input, operation: 'steer', turnId: '1' })).toMatchObject({ attachments: [reference] });
    expect(host.prepare({ operation: 'sendBatch', threadId: 'fork', access: 'workspace-write', messages: [
      { text: 'first', skills: [], images: [] }, input,
    ] })).toMatchObject({ messages: [{ attachments: [reference] }, { attachments: [reference] }] });
    expect(input.attachments).toHaveLength(2);
  });

  it('rejects invalid targets before starting, full attachments and failed storage before first send', async () => {
    const host = new PhoneThreads(() => undefined);
    const create = vi.fn(() => start('bound'));
    await expect(host.create({ ...pixel, deviceId: '../invalid' }, create)).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
    await expect(host.create(pixel, create)).rejects.toThrow();
    expect(host.get('bound')).toBeUndefined();
    expect(host.matches('bound')).toBe(false);
    expect(() => host.prepare({ ...send, images: [] })).toThrow();
    expect(() => targetAttachments(pixel,
      Array.from({ length: MAX_ATTACHMENTS }, () => ({ kind: 'file', path: '/test', name: 'test' })))).toThrow();
  });

  it('keeps old checkpoint keys and never changes a lost target into the ordinary computer', () => {
    const query = { archived: true, search: 'test' };
    expect(directoryScope(query)).toBe(JSON.stringify(['codex', true, 'test', null]));
    expect(directoryScope({ ...query, phoneId: pixel.deviceId }))
      .not.toBe(directoryScope({ ...query, phoneId: other.deviceId }));
    for (const phoneId of ['', null, 'a/b', 'a'.repeat(129), {}]) {
      expect(() => readDirectoryQuery({ ...query, phoneId })).toThrow();
    }
    expect(chatPhones([pc, pixel, { ...pixel, deviceId: 'bad/id' }])).toEqual([pixel]);
    expect(currentPhone([other], pixel)).toEqual({ ...pixel, online: false });
  });
});
