// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ToolFeed } from './toolFeed.fixture';
import { useRemoteGit } from '../../../../shared/remote-chat/useRemoteGit';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import type { GitChanges } from '../../../../shared/remote-chat/gitTypes';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
const client = createAsyncGitFixture();
let root: ReturnType<typeof createRoot>;
let panel: ReturnType<typeof useRemoteGit>;
function Fixture({ active = true, connected = true }: { active?: boolean; connected?: boolean }) {
  panel = useRemoteGit({ client, cwd: '/project', active, connected });
  return null;
}
const tick = (ms = 1000) => act(async () => vi.advanceTimersByTimeAsync(ms));
beforeEach(() => {
  vi.useFakeTimers();
  delete client.watch;
  Object.assign(client, createAsyncGitFixture());
  vi.spyOn(client, 'changes'); vi.spyOn(client, 'action');
  root = createRoot(document.createElement('div'));
});
afterEach(async () => { await act(async () => root.unmount()); vi.restoreAllMocks(); vi.useRealTimers(); });

it('shows initial loading until all reads finish and clears it on failure, retry or disconnect', async () => {
  const history = await client.history('/project', 0);
  let finish!: () => void;
  vi.spyOn(client, 'history').mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(history);
  }));
  vi.mocked(client.changes).mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => root.render(<Fixture />));
  expect(panel.loading).toBe(true);
  expect(panel.busy).toBe(false);
  await act(async () => panel.setTab('history'));
  expect(panel.loading).toBe(true);
  await act(async () => root.render(<Fixture connected={false} />));
  expect(panel.loading).toBe(false);
  await act(async () => root.render(<Fixture />));
  expect(panel.loading).toBe(true);
  await act(async () => finish());
  expect(panel.loading).toBe(false);
  expect(panel.error).toBe('unavailable');
  expect(panel.changes).toBeNull();
  vi.mocked(client.changes).mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ root: '/project', branch: 'main', head: null, files: [] });
  }));
  vi.mocked(client.history).mockResolvedValueOnce({ commits: [], hasMore: false });
  let refresh!: Promise<void>;
  await act(async () => { refresh = panel.refresh(); });
  expect(panel.loading).toBe(true);
  await act(async () => { finish(); await refresh; });
  expect(panel.loading).toBe(false);
  expect(panel.error).toBe('');
  expect(panel.changes?.files).toEqual([]);
  expect(panel.commits).toEqual([]);
});

it('applies pushes while preserving drafts, selection, notices and older history without a timer', async () => {
  const feed = new ToolFeed();
  client.watch = feed.watch;
  const data = createAsyncGitFixture();
  const changes = await data.changes('/project');
  await act(async () => root.render(<Fixture />));
  await act(async () => {
    feed.push('guiGitSettings', await data.settings());
    feed.push('guiGitRepository', await data.repository('/project'));
    feed.push('guiGitHistory', await data.history('/project', 0));
    feed.push('guiGitChanges', changes);
  });
  expect(client.changes).not.toHaveBeenCalled();
  expect(panel.changes).toEqual(changes);
  await act(async () => panel.action('fetch'));
  await act(async () => {
    panel.toggle(panel.changes!.files[0]); panel.setMessage('unfinished draft');
    panel.setDetail({ kind: 'diff', path: 'src/app.ts', title: 'app' });
  });
  await act(async () => panel.more());
  const commits = panel.commits.map(row => row.hash);
  await act(async () => panel.action('fetch'));
  const calls = vi.mocked(client.changes).mock.calls.length;
  await tick(120_000);
  await act(async () => {
    feed.push('guiGitChanges', { ...changes, branch: 'external' });
    feed.push('guiGitHistory', await data.history('/project', 0));
  });
  expect(panel.changes?.branch).toBe('external');
  expect(client.changes).toHaveBeenCalledTimes(calls);
  expect(panel.busy).toBe(false);
  expect(panel.message).toBe('unfinished draft');
  expect(panel.selected).toEqual({ 'src/app.ts': 'app-v1' });
  expect(panel.commits.map(row => row.hash)).toEqual(commits);
  expect(panel.notice).toBe('已获取远程记录');
  await act(async () => panel.setDetail({ kind: 'diff', path: 'src/app.ts', title: 'app' }));
  await tick();
  expect(panel.detail?.kind).toBe('diff');
  await act(async () => root.render(<Fixture connected={false} />));
  expect(feed.watches.size).toBe(0);
});

it('reuses identical Git snapshots and paginated history but applies changed labels and file versions', async () => {
  const feed = new ToolFeed();
  client.watch = feed.watch;
  const changes = await client.changes('/project');
  const repository = await client.repository('/project');
  const history = await client.history('/project', 0);
  const push = () => act(async () => {
    feed.push('guiGitSettings', await client.settings());
    feed.push('guiGitRepository', structuredClone(repository));
    feed.push('guiGitHistory', structuredClone(history));
    feed.push('guiGitChanges', structuredClone(changes));
  });
  await act(async () => root.render(<Fixture />));
  await push();
  await act(async () => panel.toggle(panel.changes!.files[0]));
  const first = panel;
  await push();
  expect(panel).toBe(first);
  expect(panel.commits).toBe(first.commits);
  expect(panel.selected).toBe(first.selected);
  expect(panel.changes).toBe(first.changes);
  expect(panel.repository).toBe(first.repository);
  await act(async () => panel.more());
  const full = panel.commits;
  await push();
  expect(panel.commits).toBe(full);
  expect(panel.hasMore).toBe(false);
  history.commits[0].refs = ['tag: v3'];
  repository.branches[0].occupied = true;
  changes.files[0].version = 'new';
  await push();
  expect(panel.commits[0].refs).toEqual(['tag: v3']);
  expect(panel.commits.at(-1)).toBe(full.at(-1));
  expect(panel.repository?.branches[0].occupied).toBe(true);
  expect(panel.selected).toEqual({});
});

it('keeps slow reads single-flight and runs a clicked action after the background read finishes', async () => {
  await act(async () => root.render(<Fixture />));
  const changes = panel.changes!;
  let finish!: (value: GitChanges) => void;
  vi.mocked(client.changes).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => root.render(<Fixture connected={false} />));
  await act(async () => root.render(<Fixture />));
  await tick(5000);
  expect(client.changes).toHaveBeenCalledTimes(2);
  expect(panel.busy).toBe(false);
  expect(panel.loading).toBe(false);
  let action!: Promise<void>;
  await act(async () => { action = panel.action('fetch'); });
  expect(panel.busy).toBe(true);
  expect(client.action).not.toHaveBeenCalled();
  await act(async () => { finish(changes); await action; });
  expect(client.action).toHaveBeenCalledTimes(1);
  expect(panel.notice).toBe('已获取远程记录');
});

it('waits for all reads after an error, drops stale selection, and pauses when hidden or disconnected', async () => {
  await act(async () => root.render(<Fixture />));
  await act(async () => panel.toggle(panel.changes!.files[0]));
  const next = structuredClone(panel.changes!);
  next.files[0].version = 'updated-externally';
  vi.mocked(client.changes).mockResolvedValue(next);
  let finish!: () => void;
  vi.spyOn(client, 'repository').mockRejectedValueOnce(new Error('unavailable'));
  const history = await client.history('/project', 0);
  vi.spyOn(client, 'history').mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve(history);
  }));
  await act(async () => root.render(<Fixture connected={false} />));
  await act(async () => root.render(<Fixture />));
  await tick(5000);
  expect(client.changes).toHaveBeenCalledTimes(2);
  await act(async () => finish());
  expect(panel.error).toBe('unavailable');
  await act(async () => panel.refresh());
  expect(panel.error).toBe('');
  expect(panel.selected).toEqual({});
  const count = vi.mocked(client.changes).mock.calls.length;
  await act(async () => root.render(<Fixture active={false} />));
  await tick(5000);
  expect(client.changes).toHaveBeenCalledTimes(count);
  await act(async () => root.render(<Fixture connected={false} />));
  await tick(5000);
  expect(client.changes).toHaveBeenCalledTimes(count);
  await act(async () => root.render(<Fixture />));
  expect(client.changes).toHaveBeenCalledTimes(count + 1);
});
