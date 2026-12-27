// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { EditorState } from '@codemirror/state';
import { Chunk } from '@codemirror/merge';
import { useRemoteGit, type RemoteGit } from '../../../../shared/remote-chat/useRemoteGit';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { createGitWorkspaceClient } from '../../../../shared/remote-chat/gitWorkspaceClient';
import type { TimelineClient, TimelineResponse } from '../../../../shared/remote-chat/gitExtras/timeline';
import type { GitClient } from '../../../../shared/remote-chat/gitTypes';
import { fileHistoryRequest } from '../../../../shared/project-browser/fileHistoryBridge';
import { restoreChanges } from '../../../../shared/project-browser/lineChanges';
import { savedRange } from '../../../../shared/project-browser/fileHistory';

const parent = '/app';
const child = '/app/child';
let source: GitClient;
let client: GitClient;
let root: ReturnType<typeof createRoot>;
let panel: RemoteGit;
let timeline: ReturnType<typeof vi.fn<TimelineClient>>;
let supported: boolean;

function TestPanel({ connected = true }: { connected?: boolean }) {
  panel = useRemoteGit({ client, cwd: parent, active: true, connected });
  return null;
}

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  supported = true;
  source = createAsyncGitFixture();
  const repository = source.repository;
  source.repository = async (cwd, discover) => ({ ...await repository(cwd),
    syncVersion: supported ? 1 : undefined, ...(discover && { repositories: [
      { root: parent, path: '', available: true }, { root: child, path: 'child', available: true },
    ] }) });
  timeline = vi.fn<TimelineClient>(async (cwd, request) => {
    const history = await source.history(cwd, request.action === 'search' ? request.skip : 0);
    if (request.action === 'resolve') return { kind: 'resolved', commit: history.commits[0] };
    return { kind: 'history', history };
  });
  source.timeline = timeline;
  client = createGitWorkspaceClient(source, parent).client;
  root = createRoot(document.createElement('div'));
  await act(async () => root.render(<TestPanel />));
});

afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it('filters on the chosen repository and pages the complete query without affecting draft or selection', async () => {
  await act(async () => panel.selectHistoryRepository(child));
  const filters = { text: 'needle', author: 'Alice', branch: 'main', path: 'src/index.ts' };
  await act(async () => {
    panel.setMessage('draft');
    panel.toggle(panel.changes!.files[0]);
    await panel.timeline.search(filters);
  });
  const selected = panel.selected;
  expect(timeline).toHaveBeenCalledWith(child, { action: 'search', filters, skip: 0 });
  expect(panel.timeline.result?.commits).toHaveLength(3);
  await act(async () => panel.timeline.more());
  expect(timeline).toHaveBeenCalledWith(child, { action: 'search', filters, skip: 3 });
  expect(panel.timeline.result?.commits).toHaveLength(5);
  expect(panel.timeline.result?.commits.every(commit => commit.repository === child)).toBe(true);
  await act(async () => panel.setDetail({ kind: 'files', commit: panel.timeline.result!.commits[0] }));
  await act(async () => panel.backDetail());
  expect(panel.timeline.filters).toEqual(filters);
  await act(async () => panel.selectHistoryRepository(parent));
  expect(panel.timeline.result).toBeUndefined();
  expect(panel.timeline.filters).toEqual({});
  expect(panel.message).toBe('draft');
  expect(panel.selected).toEqual(selected);
});

it('discards slow search results after a jump, cancellation or repository switch', async () => {
  const history = await source.history(parent, 0);
  for (const scenario of ['jump', 'clear', 'switch']) {
    let finish!: (reply: TimelineResponse) => void;
    timeline.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await act(async () => { void panel.timeline.search({ text: 'slow' }); });
    expect(panel.timeline.result?.loading).toBe(true);
    if (scenario === 'jump') await act(async () => panel.timeline.jump('main'));
    if (scenario === 'clear') await act(async () => panel.timeline.clear());
    if (scenario === 'switch') await act(async () => panel.selectHistoryRepository(child));
    await act(async () => finish({ kind: 'history', history }));
    if (scenario === 'jump') expect(panel.timeline.result?.commits).toHaveLength(1);
    else expect(panel.timeline.result).toBeUndefined();
  }
});

it('does not issue new operations to a legacy host or when offline', async () => {
  supported = false;
  await act(async () => panel.refresh());
  expect(panel.timeline.available).toBe(false);
  await act(async () => panel.timeline.search({ text: 'disabled' }));
  expect(timeline).not.toHaveBeenCalled();
  supported = true;
  await act(async () => panel.refresh());
  await act(async () => root.render(<TestPanel connected={false} />));
  await act(async () => panel.timeline.jump('HEAD'));
  expect(timeline).not.toHaveBeenCalled();
});

it('offers whole-file resolution only on the supported conflict status and never for unrelated errors', async () => {
  source.conflict = vi.fn().mockRejectedValueOnce(new Error('client.gitConflict.unsupported'))
    .mockRejectedValueOnce(new Error('client.gitConflict.changed'));
  await act(async () => panel.openConflict('child/src/app.ts'));
  expect(panel.wholeFilePath).toBe('child/src/app.ts');
  expect(panel.conflictPath).toBeNull();
  expect(panel.error).toBe('');
  await act(async () => panel.closeConflict());
  await act(async () => panel.openConflict('child/src/app.ts'));
  expect(panel.wholeFilePath).toBeUndefined();
  expect(panel.error).toBe('client.gitConflict.changed');
});

it('limits the embedded project-browser history bridge to the selected file and read-only actions', () => {
  const request = { path: '/app/src/a.ts', action: 'fileHistory', skip: 0 };
  const range = { start: 3, end: 7 };
  expect(fileHistoryRequest(parent, { ...request, range, cwd: '/other' })).toMatchObject({ ...request, range });
  expect(fileHistoryRequest(parent, { ...request, action: 'revisionFile', commit: 'f'.repeat(40) }))
    .toMatchObject({ action: 'revisionFile', path: request.path });
  for (const attack of [{ path: '/app-external/file' }, { path: '/app/../file' }, { path: '/app/.git/config' },
    { action: 'apply' }, { action: 'integration' }, { action: 'revisionFile', commit: 'HEAD:config' },
    { skip: -1 }, { range: { start: 3, end: 2 } }]) {
    expect(fileHistoryRequest(parent, { ...request, ...attack })).toBeUndefined();
  }
});

it('maps unchanged draft lines back to saved content and rejects modified selections', () => {
  const doc = 'inserted\nfirst\nsecond\nthird\n';
  const pristine = 'first\nsecond\nthird\n';
  const state = EditorState.create({ doc, selection: { anchor: 9, head: 22 } });
  expect(savedRange(state, pristine)).toEqual({ start: 1, end: 2 });
  expect(savedRange(EditorState.create({ doc, selection: { anchor: 0, head: 16 } }), pristine)).toBeUndefined();
});

it('restores one local change at a time, including insertions, deletions and final newlines', () => {
  for (const [original, changed] of [['old\n', 'new\n'], ['abc\nxyz\n', 'abc\n'], ['', 'text'],
    ['a\nb', 'a\nb\n'], ['a\n', 'a\nmore\n'], ['a\nb\nc\n', 'a\nc\n']]) {
    const before = EditorState.create({ doc: original }).doc;
    const after = EditorState.create({ doc: changed });
    const [chunk] = Chunk.build(before, after.doc);
    expect(after.update({ changes: restoreChanges(before, chunk) }).state.sliceDoc()).toBe(original);
  }
  const original = EditorState.create({ doc: 'a\nb\nc\nd\ne\n' }).doc;
  const after = EditorState.create({ doc: 'A\nb\nc\nd\nE\n' });
  const [chunk] = Chunk.build(original, after.doc);
  expect(after.update({ changes: restoreChanges(original, chunk) }).state.sliceDoc()).toBe('a\nb\nc\nd\nE\n');
});
