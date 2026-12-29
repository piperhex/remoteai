// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { ChatController } from '../../../../shared/remote-chat/client/controller';
import { RemoteDirectory } from '../../../../shared/remote-chat/client/directory';
import { createProjectFixture } from '../../../../shared/testing/projectFixture';
import { createDirectoryFixture } from '../../../../shared/testing/directoryFixture';
import { directoryScope, type ChatDirectoryEntry } from '../../../../shared/chat/directory/documents';
import { DirectoryJournal } from '../../../../shared/chat/directory/journal';
import { directoryIconHash } from '../../../../shared/chat/directory/icons';
import { continueProjectIndex } from '../../../../shared/chat/directory/projects';

afterEach(() => vi.useRealTimers());

it('paints cached projects before connect and switches back to ordinary paging on a legacy peer', async () => {
  const saved = new Map<string, string>();
  const storage = { read: async (key: string) => saved.get(key) ?? null,
    write: async (key: string, value: string) => { saved.set(key, value); } };
  const fixture = createProjectFixture();
  const first = new ChatController(events => ({ request: fixture.request,
    start() { fixture.listen(events.event); events.mode('direct'); events.ready(); }, stop() {} }));
  first.directoryStorage = storage;
  first.compactDirectory = true;
  first.start();
  try {
    await vi.waitFor(() => expect(first.snapshot().ready).toBe(true));
    expect(first.snapshot().sidebar.projects).toHaveLength(101);
    expect(first.snapshot().threads).toHaveLength(15);
    await first.flushCache();
  } finally { first.stop(); }
  const old = createDirectoryFixture();
  let connect!: () => void;
  const second = new ChatController(events => ({ request: old.request,
    start() { connect = () => { old.listen(events.event); events.mode('direct'); events.ready(); }; }, stop() {} }));
  second.directoryStorage = storage;
  second.start();
  try {
    await vi.waitFor(() => expect(second.snapshot().sidebar.projects).toHaveLength(101));
    expect(second.snapshot().ready).toBe(false);
    expect(old.metrics).toHaveLength(0);
    connect();
    await vi.waitFor(() => expect(second.snapshot().ready).toBe(true));
    expect(second.snapshot().sidebar.projects).toBeUndefined();
    expect(second.snapshot().threads).toHaveLength(50);
    expect(second.snapshot().projectDirectory).toBe(false);
    expect(second.snapshot().cursor).toBeTruthy();
    await second.list({ more: true });
    expect(second.snapshot().threads).toHaveLength(100);
  } finally { second.stop(); }
});

it('renders project headings without waiting for icons, while limiting in-flight icon transfers', async () => {
  const query = { archived: false, search: '', projects: true };
  const journal = new DirectoryJournal<ChatDirectoryEntry>({
    epoch: 'test', stream: 'one', scope: directoryScope(query),
  });
  const sources = new Map<string, string>();
  const groups = Array.from({ length: 10 }, (_, index): ChatDirectoryEntry => {
    const id = String(index);
    const source = 'data:image/png;base64,' + id;
    const icon = directoryIconHash(source);
    sources.set(icon, source);
    return { key: 'group:' + id, kind: 'group', id, value: { id, name: id, icon, parentId: null } };
  });
  journal.commit([...groups,
    { key: 'project:/test', kind: 'project', label: 'Test', loaded: 0, count: 1, updatedAt: 1 },
    { key: '@page', kind: 'page', cursor: null, complete: true }]);
  let active = 0, peak = 0;
  let resume!: () => void;
  const deferred = new Promise<void>(done => { resume = done; });
  const apply = vi.fn();
  const client = new RemoteDirectory({ apply, failed: vi.fn(), request: async <T,>(body: object) => {
    const input = body as { action: string; checkpoint?: ReturnType<typeof journal.checkpoint>; reference: string };
    if (input.action !== 'icon') return (input.checkpoint ? journal.resume(input.checkpoint) : journal.snapshot()) as T;
    active++;
    peak = Math.max(peak, active);
    await deferred;
    active--;
    return { source: sources.get(input.reference) } as T;
  } });
  const initial = await client.read(query);
  expect(initial.sidebar.projects?.[0].label).toBe('Test');
  expect(initial.sidebar.grouping!.groups[0].icon).toBeUndefined();
  expect(active).toBe(2);
  resume();
  await vi.waitFor(() => expect(apply.mock.lastCall![1].sidebar.grouping.groups.at(-1).icon).toBeTruthy());
  expect(peak).toBe(2);
});

it('reports a lost index page once and cancels a queued continuation on disconnect', async () => {
  vi.useFakeTimers();
  const failed = vi.fn();
  const read = vi.fn().mockRejectedValue(new Error('offline'));
  const stop = continueProjectIndex(() => true, read, failed);
  stop();
  await vi.runAllTimersAsync();
  expect(read).not.toHaveBeenCalled();
  continueProjectIndex(() => true, read, failed);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(read).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledOnce();
  expect(failed).toHaveBeenCalledWith(expect.objectContaining({ message: 'offline' }));
});
