import { afterEach, expect, it, vi } from 'vitest';
import { originalText } from '../../../../shared/git/diff/editPosition';
import { SourceDraft, type SourceFile } from '../../../../shared/git/staging/sourceDraft';
import type { GitChanges, GitClient } from '../../../../shared/remote-chat/gitTypes';
import type { StagingResponse } from '../../../../shared/remote-chat/gitExtras/staging';
import { pricing } from '../../e2e/git-folding-fixture';

const root = '/project/child';
const branch = 'main';
const snapshot = { head: 'abc', file: { path: 'file.ts', version: 'changed' } };
const target = { root, branch, snapshot };
const file: SourceFile = { kind: 'source', text: 'initial\n', revision: 'r1', readOnly: false };
const done = { kind: 'done', saved: { revision: 'r2', version: 'edit:2' } } as const;

function setup(options: Partial<SourceFile> = {}) {
  vi.useFakeTimers();
  const staging = vi.fn<NonNullable<GitClient['staging']>>().mockResolvedValue(done);
  const changes = vi.fn<GitClient['changes']>();
  const draft = new SourceDraft({ staging, changes }, target, { ...file, ...options });
  return { draft, changes, staging };
}

afterEach(() => { vi.useRealTimers(); });

it('debounces typing, waits for composition, and uses the acknowledged version for another save', async () => {
  const { draft, staging, changes } = setup();
  draft.update('a');
  await vi.advanceTimersByTimeAsync(500);
  draft.composition(true);
  draft.update('an');
  await vi.advanceTimersByTimeAsync(900);
  expect(staging).not.toHaveBeenCalled();
  expect(await draft.flush()).toBe(false);
  draft.update('安');
  draft.composition(false);
  await vi.advanceTimersByTimeAsync(599);
  expect(staging).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(staging).toHaveBeenCalledWith(root, { action: 'save', ...snapshot, revision: 'r1', text: '安' });
  expect(draft.snapshot().state).toBe('saved');
  draft.update('安\r\n');
  await draft.flush();
  expect(staging).toHaveBeenLastCalledWith(root, { action: 'save', head: 'abc',
    file: { path: 'file.ts', version: 'edit:2' }, text: '安\r\n', revision: 'r2' });
  expect(changes).not.toHaveBeenCalled();
  expect(draft.dirty).toBe(false);
});

it('serializes overlapping saves even when undo returns to the initial text before acknowledgement', async () => {
  const { draft, staging } = setup();
  let resolve!: (result: StagingResponse) => void;
  staging.mockReturnValueOnce(new Promise(result => { resolve = result; }));
  draft.update('second');
  await vi.advanceTimersByTimeAsync(600);
  expect(draft.snapshot().state).toBe('saving');
  draft.update('third');
  draft.update(file.text);
  const blur = draft.flush();
  const leave = draft.flush();
  expect(staging).toHaveBeenCalledTimes(1);
  expect(draft.discard()).toBe(false);
  resolve(done);
  expect(await Promise.all([blur, leave])).toEqual([true, true]);
  await vi.advanceTimersByTimeAsync(900);
  expect(staging).toHaveBeenCalledTimes(2);
  expect(staging.mock.calls[1][1]).toMatchObject({ action: 'save', text: file.text, revision: 'r2' });
  expect(draft.text).toBe(file.text);
});

it('keeps failed input, requires an explicit retry, and cancels abandoned edits on reconnect', async () => {
  const { draft, staging } = setup();
  staging.mockRejectedValueOnce(new Error('lost response'));
  draft.update('draft');
  expect(await draft.flush()).toBe(false);
  expect(draft.snapshot().state).toBe('failed');
  draft.update('edited');
  expect(await draft.flush()).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(staging).toHaveBeenCalledTimes(1);
  expect(await draft.flush(true)).toBe(true);
  expect(draft.text).toBe('edited');
  draft.update('offline');
  draft.connect(false);
  await vi.advanceTimersByTimeAsync(700);
  expect(await draft.flush()).toBe(false);
  draft.connect(true);
  expect(draft.discard()).toBe(true);
  await vi.advanceTimersByTimeAsync(900);
  expect(draft.text).toBe('edited');
  expect(staging).toHaveBeenCalledTimes(2);
});

it('never writes an untouched file, a read-only file, or an undone draft', async () => {
  const { draft, staging } = setup({ readOnly: true });
  draft.update('modified');
  expect(await draft.flush()).toBe(true);
  expect(staging).not.toHaveBeenCalled();
  const writable = setup();
  writable.draft.update('test');
  writable.draft.update(file.text);
  await vi.runAllTimersAsync();
  expect(writable.draft.snapshot().state).toBe('clean');
  expect(writable.staging).not.toHaveBeenCalled();
});

function legacy() {
  const setupResult = setup();
  const { changes, staging } = setupResult;
  const owner: GitChanges = { root, head: 'abc', branch,
    files: [{ ...snapshot.file, version: 'next', status: ' M', originalPath: null, conflict: false }] };
  changes.mockResolvedValue({ ...owner, root: '/project', workspaces: [owner] });
  staging.mockResolvedValueOnce({ kind: 'done' });
  return { ...setupResult, owner };
}

it('checks the previous text in the correct repository when connected to an older host', async () => {
  const { draft, changes, staging } = legacy();
  draft.update('first');
  await draft.flush();
  staging.mockResolvedValueOnce({ ...file, text: 'first', revision: 'r3' });
  draft.update('newest');
  expect(await draft.flush()).toBe(true);
  expect(changes).toHaveBeenCalledWith(root);
  expect(staging.mock.calls[1]).toEqual([root, { action: 'source', head: 'abc',
    file: { path: 'file.ts', version: 'next' } }]);
  expect(staging.mock.calls[2][1]).toMatchObject({ action: 'save', revision: 'r3', text: 'newest' });
});

it.each(['branch', 'removed', 'read-only', 'contents', 'head', 'network'])(
  'does not overwrite on a legacy host after a change to %s', async reason => {
    const { draft, changes, owner, staging } = legacy();
    draft.update('first');
    await draft.flush();
    if (reason === 'branch') owner.branch = 'elsewhere';
    if (reason === 'removed') owner.files = [];
    if (reason === 'head') owner.head = 'def';
    if (reason === 'network') changes.mockRejectedValueOnce(new Error('offline'));
    const text = reason === 'contents' ? 'external' : 'first';
    staging.mockResolvedValueOnce({ ...file, text, readOnly: reason === 'read-only' });
    draft.update('unsaved');
    expect(await draft.flush()).toBe(false);
    expect(staging.mock.calls.filter(([, request]) => request.action === 'save')).toHaveLength(1);
    expect(draft.snapshot().state).toBe('failed');
    expect(draft.text).toBe('unsaved');
  });

it('restores unchanged gaps only from verified full text and respects final newline markers', () => {
  const { path, source, patch } = pricing;
  const original = originalText(path, patch, source);
  expect(original).toContain(source.split('\n')[0]);
  expect(original).toContain(source.split('\n').at(-2));
  expect(originalText(path, patch, source.replace('limit = 16', 'limit = 17'))).toBeUndefined();
  const marker = '\\ No newline at end of file';
  expect(originalText(path, '@@ -1 +1 @@\n-before\n+after\n', 'after\r\n')).toBe('before\n');
  expect(originalText(path, '@@ -1 +1 @@\n-before\n' + marker + '\n+after\n', 'after\n')).toBe('before');
  expect(originalText(path, '@@ -1 +1 @@\n-before\n+after\n' + marker + '\n', 'after')).toBe('before\n');
  expect(originalText(path, '@@ -1 +1,2 @@\n a\n+b\n' + marker + '\n', 'a\nb')).toBe('a\n');
  expect(originalText(path, '@@ -0,0 +1 @@\n+new\n', 'new\n')).toBe('');
  expect(originalText(path, '@@ -1 +0,0 @@\n-old\n', '')).toBe('old\n');
});
