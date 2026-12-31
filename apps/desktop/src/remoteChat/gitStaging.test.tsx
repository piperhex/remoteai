// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRemoteGit, type RemoteGit } from '../../../../shared/remote-chat/useRemoteGit';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { createGitWorkspaceClient } from '../../../../shared/remote-chat/gitWorkspaceClient';
import { commitSelected } from '../../../../shared/remote-chat/gitWorkspaceCommit';
import { createGuiToolsClient } from '../../../../shared/remote-chat/guiTools';
import { localSelection, type CommitPart, type StagingRequest } from '../../../../shared/remote-chat/gitExtras/staging';
import { previewCommit } from '../../../../shared/git/staging/model';
import type { GitClient, GitCommitRequest } from '../../../../shared/remote-chat/gitTypes';
import { localGitClient } from '../pages/codexGui/localGitClient';
import { invoke } from '../api/backend';

vi.mock('../api/backend', () => ({ invoke: vi.fn() }));

const part: CommitPart = { path: 'src/app.ts', scope: 'unstaged', digest: 'first', lines: [5, 6] };
let panel: RemoteGit;
let root: Root;
let client: GitClient;
let source: GitClient;

function Fixture() {
  panel = useRemoteGit({ client, cwd: '/project', active: true, connected: true });
  return null;
}

async function mount(legacy = false) {
  source = createAsyncGitFixture();
  const repo = source.repository;
  if (!legacy) source.repository = async cwd => ({ ...await repo(cwd), syncVersion: 1 });
  source.staging = vi.fn(async (cwd: string, input: StagingRequest) => {
    if (input.action === 'commit') return { kind: 'commit' as const, hash: 'selected' };
    if (input.action === 'preview') return { kind: 'preview' as const, text: cwd, truncated: false, warnings: [] };
    throw new Error('unexpected call');
  });
  vi.spyOn(source, 'commit');
  vi.spyOn(source, 'generateMessage');
  client = createGitWorkspaceClient(source, '/project').client;
  await act(async () => root.render(<Fixture />));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});

afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it('uses the same line selection and options for review, AI generation and the final commit', async () => {
  await mount();
  const file = panel.changes!.files[0];
  await act(async () => {
    panel.toggle(file); panel.setPart(file, part); panel.setCommitOptions({ signOff: true });
  });
  const snapshot = panel.commitSnapshot();
  expect(snapshot.selection).toEqual({ parts: [part], signOff: true });
  const expected = { head: snapshot.head, files: snapshot.files, selection: snapshot.selection };
  await previewCommit(panel);
  await act(async () => panel.generateMessage());
  await act(async () => panel.commit());
  expect(source.staging).toHaveBeenNthCalledWith(1, '/project', { ...expected, action: 'preview' });
  expect(source.generateMessage).toHaveBeenCalledExactlyOnceWith({ ...expected, cwd: '/project', language: 'zh' });
  expect(source.staging).toHaveBeenNthCalledWith(2, '/project',
    { ...expected, action: 'commit', branch: 'main', message: 'feat: 更新 src/app.ts' });
  expect(source.commit).not.toHaveBeenCalled();
  expect(panel.activePart(file)).toBeUndefined();
  expect(panel.commitOptions).toEqual({});
});

it('ties amend to a revision, clearing only the previous message that was automatically filled', async () => {
  await mount();
  const current = await source.changes('/project');
  await act(async () => panel.setAmend(true, 'previous subject'));
  await act(async () => panel.refresh());
  expect(panel.message).toBe('previous subject');
  expect(panel.commitOptions.amend).toBe(true);
  source.changes = async () => ({ ...current, head: 'another' });
  await act(async () => panel.refresh());
  expect(panel.message).toBe('');
  expect(panel.commitOptions.amend).toBe(false);
  await act(async () => panel.setAmend(true, 'another subject'));
  await act(async () => panel.setMessage('manual edit'));
  source.changes = async () => ({ ...current, head: 'another', branch: 'alternate' });
  await act(async () => panel.refresh());
  expect(panel.message).toBe('manual edit');
  expect(panel.commitOptions.amend).toBe(false);
});

it('drops changed and deselected line subsets instead of applying them to a different version', async () => {
  await mount();
  const file = panel.changes!.files[0];
  await act(async () => { panel.toggle(file); panel.setPart(file, part); });
  expect(panel.activePart({ ...file, version: 'newer' })).toBeUndefined();
  await act(async () => panel.toggle(file));
  await act(async () => panel.toggle(file));
  expect(panel.commitSnapshot().selection?.parts).toBeUndefined();
  await act(async () => panel.setPart(file, part));
  const previous = await source.changes('/project');
  source.changes = async () => ({ ...previous, files: [{ ...file, version: 'replaced' }] });
  await act(async () => panel.refresh());
  expect(panel.selected).toEqual({});
  expect(panel.activePart(file)).toBeUndefined();
});

it('old hosts cannot silently commit both layers of a partially staged file', async () => {
  await mount(true);
  const file = panel.changes!.files.find(item => item.status === 'MM')!;
  await act(async () => { panel.toggle(file); panel.setMessage('only staged'); });
  expect(panel.mixedSelected).toBe(true);
  expect(panel.canCommit).toBe(false);
  expect(panel.canGenerateMessage).toBe(false);
  await expect(client.commit({ ...panel.commitSnapshot(), message: 'only staged' })).rejects.toThrow('upgradeMixed');
  expect(source.commit).not.toHaveBeenCalled();
});

it('routes a context-menu commit for a mixed file through the safe action', async () => {
  await mount();
  const file = panel.changes!.files.find(item => item.status === 'MM')!;
  await act(async () => panel.requestFileAction('commit', file));
  await act(async () => panel.confirmFileAction('only staged'));
  expect(source.staging).toHaveBeenCalledExactlyOnceWith('/project', expect.objectContaining({
    action: 'commit', selection: {}, message: 'only staged', files: [{ path: file.path, version: file.version }],
  }));
  expect(source.commit).not.toHaveBeenCalled();
});

it('keeps a child repository line selection scoped to its path and out of the parent', () => {
  const entry = { root: '/project/sub', path: 'sub', available: true };
  const child = { ...part, path: 'sub/src/app.ts', digest: 'child' };
  const selection = { parts: [part, child], author: 'Alex <alex@example.invalid>' };
  const files = [{ path: 'src/app.ts', version: 'v1' }];
  expect(localSelection(selection, entry, files)).toEqual({ author: selection.author,
    parts: [{ ...child, path: 'src/app.ts' }] });
  expect(localSelection(selection, { ...entry, path: '' }, files).parts).toEqual([part]);
  expect(localSelection(selection, entry, []).parts).toEqual([]);
});

it('fails closed when a scoped commit reaches a legacy host', async () => {
  const client = createAsyncGitFixture();
  const request: GitCommitRequest = { cwd: '/project', head: 'first', files: [{ path: 'src/app.ts', version: 'v1' }],
    message: 'partial', selection: { parts: [part] } };
  const commit = vi.spyOn(client, 'commit');
  await expect(commitSelected(client, request, 'main')).rejects.toThrow('client.gitStaging.unavailable');
  expect(commit).not.toHaveBeenCalled();
});

it('routes commit checks to the project host while preserving the older task review contract', async () => {
  const request = vi.fn(async () => ({}));
  const { git: remote, review } = createGuiToolsClient(request as <T>(body: object) => Promise<T>);
  await remote.checks?.snapshot('/project');
  await remote.checks?.run('/project', 'lint', 'revision');
  expect(request).toHaveBeenNthCalledWith(1, { operation: 'guiGitWorkflowV1', tool: 'checks',
    cwd: '/project', request: { action: 'snapshot' } });
  expect(request).toHaveBeenNthCalledWith(2, { operation: 'guiGitWorkflowV1', tool: 'checks',
    cwd: '/project', request: { action: 'run', check: 'lint', revision: 'revision' } });
  await review.snapshot('/agent');
  expect(request).toHaveBeenNthCalledWith(3, { operation: 'guiTaskReview', action: 'snapshot', cwd: '/agent' });
  await localGitClient.checks?.snapshot('/project');
  expect(invoke).toHaveBeenCalledWith('codex_gui_git_tool', { request: {
    operation: 'review', action: 'commitSnapshot', cwd: '/project',
  } });
  await localGitClient.checks?.run('/project', 'test', 'revision');
  expect(invoke).toHaveBeenCalledWith('codex_gui_git_tool', { request: {
    operation: 'review', action: 'run', cwd: '/project', check: 'test', revision: 'revision',
  } });
});
