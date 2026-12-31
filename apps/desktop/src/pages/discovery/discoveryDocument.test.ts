import { createHash, randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { appendDownloadedFile } from '../../../../../shared/chat/DownloadedFileContext';
import { submittedAttachment, type AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import { DiscoverySources, type DiscoveryRequest } from '../../../../../shared/conversation/discoveryDocument';
import { remoteAttachments } from '../../../../../shared/remote-chat/composerAttachments';

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const encode = (value: string) => Buffer.from(value).toString('base64');

function fixture() {
  const sources = new DiscoverySources(randomUUID);
  let current = '原文';
  const replace = vi.fn((bytes: Uint8Array) => {
    current = Buffer.from(bytes).toString();
    return 'saved' as const;
  });
  const source = { id: randomUUID(), read: vi.fn(async () => ({ bytes: current, replace })) };
  const discovery = sources.bind('notes', source, 'relay');
  const file: AttachmentReference = { kind: 'file', path: '', name: '[笔记] 计划.md', data: encode(current), discovery };
  const requests: DiscoveryRequest[] = [];
  const event = (binding = discovery.binding) => {
    const requestId = randomUUID();
    return { requestId, challenge: hash(requestId + ':' + binding) };
  };
  const execute = async (overrides: object = {}, challenge = event()) => {
    const command = { action: 'read', module: 'notes', id: source.id, limit: 2000, ...overrides };
    const request = async <T>(body: DiscoveryRequest) => {
      requests.push(body);
      return command as T;
    };
    const before = requests.length;
    await sources.receive({ request, subscribe: () => () => {} }, challenge);
    const last = requests.at(-1);
    if (requests.length > before && last?.action === 'finish') return last.result;
  };
  return { sources, file, event, source, replace, requests, execute };
}

afterEach(() => vi.useRealTimers());

it('preserves source identity through submission, including identical uploads with different origins', () => {
  const { file } = fixture();
  const second = fixture().file;
  const uploads = appendDownloadedFile([file], second, 'relay');
  expect(uploads[1]).toEqual({ ...second, name: '(2) ' + file.name });
  expect(appendDownloadedFile(uploads, second, 'relay')).toEqual(uploads);
  const visible = appendDownloadedFile(uploads, { ...file, discovery: undefined }, 'relay');
  expect(visible[2].name).toBe('(3) ' + file.name);
  expect(remoteAttachments(visible.map(submittedAttachment), 'relay')).toEqual(visible);
});

it('validates source metadata and strips extra fields at the remote boundary', () => {
  const { file } = fixture();
  const { discovery } = file;
  const validate = (changes: object) => remoteAttachments([{ ...file, ...changes }], 'relay');
  expect(validate({ discovery: { ...discovery, private: 'unused' } })).toEqual([file]);
  for (const changes of [
    { name: 'a.xlsx' }, { path: '/some/path' }, { kind: 'ssh' }, { data: undefined },
    { discovery: { ...discovery, id: 'invalid' } }, { discovery: { ...discovery, binding: undefined } },
    { discovery: { ...discovery, module: 'constructor' } },
  ]) expect(() => validate(changes)).toThrow();
  expect(validate({ name: '[表格] 预览.xlsx', discovery: { module: 'workbooks' } })[0].discovery)
    .toEqual({ module: 'workbooks' });
});

it('reads the current original, validates its revision and refuses to overwrite subsequent edits', async () => {
  const { execute, replace, file } = fixture();
  expect(await execute()).toEqual({ status: 'read', data: file.data });
  const save = { action: 'save', revision: hash('原文'), data: encode('修改后') };
  expect(await execute(save)).toEqual({ status: 'saved' });
  expect(await execute(save)).toEqual({ status: 'changed' });
  expect(await execute()).toEqual({ status: 'read', data: save.data });
  expect(replace).toHaveBeenCalledTimes(1);
  expect(await execute({ action: 'save', revision: hash('修改后'), data: '' })).toEqual({ status: 'saved' });
  expect(await execute()).toEqual({ status: 'read', data: '' });
});

it('claims a broadcast once even with the main chat and a floating conversation connected', async () => {
  const { execute, event, requests, replace } = fixture();
  const challenge = event();
  const save = { action: 'save', revision: hash('原文'), data: encode('更新') };
  await Promise.all([execute(save, challenge), execute(save, challenge)]);
  await execute(save, challenge);
  expect(requests.map(request => request.action)).toEqual(['claim', 'finish']);
  expect(replace).toHaveBeenCalledTimes(1);
});

it('retries a lost Webhook claim but never replays a write after a lost receipt', async () => {
  const sources = new DiscoverySources(randomUUID);
  const perform = vi.fn(async () => ({ status: 'updated' as const, messageIds: [] }));
  const { binding, id } = sources.bindWebhooks({ perform });
  const requestId = randomUUID();
  const event = { requestId, challenge: hash(requestId + ':' + binding) };
  let claims = 0;
  const request = async <T>(body: DiscoveryRequest) => {
    if (body.action !== 'claim' || ++claims === 1) throw new Error('lost');
    return { module: 'webhooks', id, action: 'setStatus', messageIds: [randomUUID()], handled: true } as T;
  };
  const receive = () => sources.receive({ request, subscribe: () => () => {} }, event);
  await expect(receive()).rejects.toThrow('lost');
  expect(perform).not.toHaveBeenCalled();
  await expect(receive()).rejects.toThrow('lost');
  await receive();
  expect(perform).toHaveBeenCalledTimes(1);
  expect(claims).toBe(2);
});

it('never reads or writes a different document, or sends data past the byte limit', async () => {
  const { execute, replace, source, requests, event } = fixture();
  expect(await execute({}, event(randomUUID()))).toBeUndefined();
  expect(requests).toHaveLength(0);
  expect(await execute({ id: randomUUID() })).toEqual({ status: 'unavailable' });
  expect(await execute({ module: 'boards' })).toEqual({ status: 'unavailable' });
  expect(source.read).not.toHaveBeenCalled();
  expect(await execute({ limit: 2 })).toEqual({ status: 'tooLarge' });
  expect(await execute({ action: 'save', revision: hash('原文'), limit: 6, data: encode('内容太大') }))
    .toEqual({ status: 'tooLarge' });
  expect(replace).not.toHaveBeenCalled();
});

it('drops outstanding work on logout and expires the local binding even if the host remains online', async () => {
  vi.useFakeTimers();
  const f = fixture();
  f.source.read.mockImplementationOnce(async () => {
    f.sources.clear();
    return { bytes: '原文', replace: f.replace };
  });
  await f.execute({ action: 'save', revision: hash('原文'), data: encode('stale') });
  await f.execute();
  expect(f.requests.map(request => request.action)).toEqual(['claim']);
  expect(f.replace).not.toHaveBeenCalled();
  const expired = fixture();
  vi.advanceTimersByTime(8 * 60 * 60_000);
  await expired.execute();
  expect(expired.requests).toEqual([]);
});
