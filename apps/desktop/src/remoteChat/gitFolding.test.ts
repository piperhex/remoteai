import { expect, it, vi } from 'vitest';
import { pricing } from '../../e2e/git-folding-fixture';
import { contextReader } from '../../../../shared/git/diff/context';
import { blameLine, blameReader } from '../../../../shared/git/diff/useDiffBlame';
import { openFold, type Openings } from '../../../../shared/git/diff/folding';
import { buildComparison } from '../../../../shared/git/diff/model';
import { createGitWorkspaceClient } from '../../../../shared/remote-chat/gitWorkspaceClient';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { createGitRepositoriesFixture } from '../../../../shared/remote-chat/testing/gitRepositoriesFixture';

const { path, patch, source, lines } = pricing;
const context = { text: source, lines };
const compare = (open: Openings) => buildComparison(path, patch, context, open);
const folds = (open: Openings) => compare(open).blocks.flatMap(block => block.fold ? [block.fold] : []);
const offsets = (open: Openings) => compare(open).changes.map(change => change.unified.map(entry => entry.offset));

it('starts with four context lines, progressively opens both sides and preserves independent gaps', () => {
  const closed = new Map();
  const [first, middle, other, , , last] = folds(closed);
  expect(first).toMatchObject({ oldStart: 1, newStart: 1, count: 21, edge: 'start' });
  expect(middle).toMatchObject({ oldStart: 31, newStart: 32, count: 43 });
  expect(last).toMatchObject({ oldStart: 231, newStart: 234, count: 17, edge: 'end' });
  const once = openFold(closed, middle.id);
  expect(folds(once)[1]).toMatchObject({ oldStart: 35, newStart: 36, count: 35 });
  const twice = openFold(once, middle.id);
  expect(folds(twice)[1]).toMatchObject({ oldStart: 43, newStart: 44, count: 19 });
  expect(folds(twice)[2]).toEqual(other);
  const separate = openFold(twice, other.id, true);
  expect(folds(separate)[1]).toEqual(folds(twice)[1]);
  const full = openFold(separate, middle.id);
  expect(folds(full)).toEqual(folds(closed).filter(fold => fold.id !== middle.id && fold.id !== other.id));
  for (const state of [once, twice, separate, full, 'all'] as const) {
    expect(offsets(state)).toEqual(offsets(closed));
    expect(compare(state)).toMatchObject({ added: 8, removed: 5, verified: true });
  }
  const restored = compare('all').blocks.flatMap(block => block.right);
  expect(restored.map(row => row.line.text).join('\n') + '\n').toBe(source);
  expect(restored[35]).toMatchObject({ line: { kind: 'context', oldLine: 35, newLine: 36 }, offset: -1 });
});

it('only adds context on the inner edge at the beginning or end and checks the full snapshot', () => {
  const closed = new Map();
  const [first, , , , , last] = folds(closed);
  const open = openFold(openFold(closed, first.id), last.id);
  expect(folds(open)[0]).toMatchObject({ oldStart: 1, newStart: 1, count: 17 });
  expect(folds(open).at(-1)).toMatchObject({ oldStart: 235, newStart: 238, count: 13 });
  const preview = buildComparison(path, patch, { lines }, open);
  expect(preview.verified).toBe(false);
  expect(preview.blocks.at(-1)?.fold?.edge).toBe('end');
  for (const value of [{ lines, text: source.replace('limit = 16', 'limit = 17') },
    { lines: lines + 1, text: source }, { lines: -1 }, { lines: 100_001 }]) {
    const stale = buildComparison(path, patch, value, open);
    expect(stale.verified).toBe(false);
    expect(stale.blocks.flatMap(block => block.right).some(entry => entry.offset === -1)).toBe(false);
  }
});

it('keeps word highlighting on the modified row alongside adjacent insertions and deletions', () => {
  const [first, , , fourth] = compare(new Map()).changes;
  expect(first.left[0].peer).toBe(first.right[1].line);
  expect(first.right[0].peer).toBeUndefined();
  expect(fourth.left[0].peer).toBe(fourth.right[2].line);
  const deletion = buildComparison(path, '@@ -1,3 +1,2 @@\n-head 1\n-obsolete\n-tail 2\n+head 3\n+tail 4');
  expect(deletion.changes[0].left.map(row => row.peer?.text)).toEqual(['head 3', undefined, 'tail 4']);
});

const root = '/project';
it('reads exactly the requested commit on an older host and rejects mismatched or truncated results', async () => {
  const client = createAsyncGitFixture();
  const [commit] = (await client.history(root, 0)).commits;
  const target = { kind: 'revision' as const, path, commit: commit.hash };
  client.workspace = vi.fn().mockRejectedValue(new Error('unknown variant `diffContext`'));
  const result = { kind: 'revisionFile', commit, path, text: source, truncated: false, diff: { text: patch } };
  client.timeline = vi.fn().mockResolvedValueOnce(result).mockResolvedValueOnce({ ...result, path: 'other' })
    .mockResolvedValueOnce({ ...result, commit: { ...commit, hash: 'other' } })
    .mockResolvedValueOnce({ ...result, truncated: true });
  const read = contextReader(client, root, target)!;
  await expect(read(true)).resolves.toEqual(context);
  for (let i = 0; i < 3; i++) await expect(read(false)).rejects.toThrow('sourceUnavailable');
  expect(client.timeline).toHaveBeenCalledWith(root, { action: 'revisionFile', path, commit: commit.hash });
});

it('never substitutes the working copy for a mixed index or a stale review', async () => {
  const client = createAsyncGitFixture();
  const target = { kind: 'staging' as const, head: 'head', file: { path, version: 'one' },
    scope: 'staged' as const, digest: 'expected' };
  client.staging = vi.fn().mockResolvedValue({ kind: 'source', text: source });
  expect(contextReader(client, root, target, false)).toBeUndefined();
  await expect(contextReader(client, root, target, true)!(true)).resolves.toEqual(context);
  client.workspace = vi.fn().mockRejectedValue(new Error('client.gitStaging.stalePreview'));
  await expect(contextReader(client, root, target, true)!(false)).rejects.toThrow('stalePreview');
  expect(client.staging).toHaveBeenCalledTimes(1);
});

it('uses child-relative workspace paths and reads revisions from the chosen repository', async () => {
  const host = createGitRepositoriesFixture(root);
  host.workspace = vi.fn().mockResolvedValueOnce({ kind: 'diffContext', ...context })
    .mockResolvedValueOnce({ kind: 'diffContext', ...context })
    .mockResolvedValue({ kind: 'diffBlame', commits: [], ranges: [] });
  const { client } = createGitWorkspaceClient(host, root);
  const child = root + '/packages/shared';
  const working = { kind: 'working' as const, path: 'packages/shared/' + path, version: 'one' };
  const revision = { kind: 'revision' as const, path, commit: 'a'.repeat(40) };
  await contextReader(client, root, working)!(true);
  await contextReader(client, child, revision)!(false);
  await blameReader(client.workspace, root, working)!('left');
  await blameReader(client.workspace, child, revision)!('right');
  expect(host.workspace).toHaveBeenNthCalledWith(1, child,
    { action: 'diffContext', target: { ...working, path }, preview: true });
  expect(host.workspace).toHaveBeenNthCalledWith(2, child,
    { action: 'diffContext', target: revision, preview: false });
  expect(host.workspace).toHaveBeenNthCalledWith(3, child,
    { action: 'diffBlame', target: { ...working, path }, side: 'left' });
  expect(host.workspace).toHaveBeenNthCalledWith(4, child,
    { action: 'diffBlame', target: revision, side: 'right' });
});

it('uses real source coordinates for each side and for deletions in a unified diff', () => {
  const context = { kind: 'context', oldLine: 12, newLine: 17, text: '' } as const;
  expect(blameLine('left', context)).toEqual({ side: 'left', number: 12 });
  expect(blameLine('right', context)).toEqual({ side: 'right', number: 17 });
  expect(blameLine('unified', context)).toEqual({ side: 'right', number: 17 });
  expect(blameLine('unified', { kind: 'remove', oldLine: 19, text: '' })).toEqual({ side: 'left', number: 19 });
  expect(blameLine('unified', { kind: 'add', newLine: 21, text: '' })).toEqual({ side: 'right', number: 21 });
});
