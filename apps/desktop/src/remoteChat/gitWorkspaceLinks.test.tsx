// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { GitChange, GitChanges, GitClient, GitCommitRequest } from '../../../../shared/remote-chat/gitTypes';
import type { SyncClient } from '../../../../shared/remote-chat/gitExtras/sync';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { createGitWorkspaceClient } from '../../../../shared/remote-chat/gitWorkspaceClient';
import { useRemoteGit, type RemoteGit } from '../../../../shared/remote-chat/useRemoteGit';

const root = '/project';
const child = '/project/lib';
const parentHead = '1'.repeat(40);
const original = '2'.repeat(40);
const staged = '3'.repeat(40);
const checkout = '4'.repeat(40);
const next = '5'.repeat(40);
const parentNext = '6'.repeat(40);

function fixture({ index = staged, head = checkout, available = true, metadata = true } = {}) {
  const link: GitChange = { path: 'lib', version: 'link-v1', originalPath: null, conflict: false,
    status: index === original ? ' M' : 'MM', submodule: true, referenceChanged: head !== original || index !== original,
    ...(metadata && { indexGitlink: index, worktreeGitlink: head }) };
  const parent: GitChanges = { root, head: parentHead, branch: 'main', files: [link] };
  const nested: GitChanges = { root: child, head, branch: 'feature', files: [
    { path: 'lib.ts', version: 'file-v1', originalPath: null, conflict: false, status: ' M' },
  ] };
  const source = createAsyncGitFixture();
  const repositories = [{ root, available: true, path: '' }, { root: child, path: 'lib', available }];
  const events: string[] = [];
  const sync = vi.fn<SyncClient>(async (cwd, request) => {
    if (request.action === 'push') events.push('push:' + cwd);
    return { kind: 'done' };
  });
  const staging = vi.fn<NonNullable<GitClient['staging']>>(async (cwd, request) => {
    if (request.action !== 'commit') throw new Error('unexpected action');
    events.push('commit:' + cwd);
    if (cwd === child) {
      nested.head = next;
      link.version = 'link-v2';
      if (metadata) link.worktreeGitlink = next;
      link.referenceChanged = true;
      return { kind: 'commit', hash: next };
    }
    return { kind: 'commit', hash: parentNext };
  });
  const client: GitClient = {
    ...source, sync, staging,
    repository: async (cwd, discover) => ({ ...await source.repository(cwd), syncVersion: 1,
      ...(discover && { repositories }) }),
    changes: async cwd => structuredClone(cwd === child ? nested : parent),
  };
  const workspace = createGitWorkspaceClient(client, root).client;
  const request = (auto: boolean): GitCommitRequest => ({
    cwd: root, head: parentHead, message: 'selected',
    files: [auto ? { path: 'lib/lib.ts', version: 'file-v1' } : { path: 'lib', version: link.version }],
    selection: auto ? { parts: [{ path: 'lib/lib.ts', lines: [7], scope: 'unstaged', digest: 'p1' }] } : {},
    pushTargets: [parent, nested].map(item => ({ root: item.root, branch: item.branch, head: item.head,
      version: 'remote', remote: 'origin', expected: null, target: item.branch!, setUpstream: false })),
  });
  return { link, events, sync, staging, request, workspace };
}

it('commits a manually selected staged pointer locally without replacing it or touching the child', async () => {
  const test = fixture();
  await test.workspace.commit(test.request(false));
  expect(test.events).toEqual(['commit:/project']);
  expect(test.staging).toHaveBeenCalledWith(root, expect.objectContaining({
    selection: {}, files: [{ path: 'lib', version: 'link-v1' }],
  }));
  expect(test.sync).not.toHaveBeenCalled();
});

it.each([true, false])('refuses to publish a different checked-out commit before writes (auto=%s)', async auto => {
  const test = fixture();
  await expect(test.workspace.commitAndPush!(test.request(auto))).rejects.toThrow('filesOrBranches');
  if (auto) await expect(test.workspace.commit(test.request(true))).rejects.toThrow('filesOrBranches');
  expect(test.staging).not.toHaveBeenCalled();
  expect(test.sync).not.toHaveBeenCalled();
});

it('does not silently publish a staged gitlink to an unavailable child or guess on an old server', async () => {
  for (const test of [fixture({ available: false }), fixture({ metadata: false })]) {
    await expect(test.workspace.commitAndPush!(test.request(false))).rejects.toThrow();
    expect(test.sync).not.toHaveBeenCalled();
    expect(test.staging).not.toHaveBeenCalled();
  }
});

it('publishes the matching child revision before an explicitly selected parent link', async () => {
  const test = fixture({ head: staged });
  await test.workspace.commitAndPush!(test.request(false));
  expect(test.events).toEqual(['push:/project/lib', 'commit:/project', 'push:/project']);
  expect(test.sync).toHaveBeenCalledWith(child, expect.objectContaining({
    action: 'push', snapshot: { head: staged, branch: 'feature' },
  }));
  expect(test.staging).toHaveBeenCalledWith(root, expect.objectContaining({ selection: {} }));
});

it('keeps ordinary references on a v1 host without sending unsupported selection fields', async () => {
  const test = fixture({ index: original, head: original, metadata: false });
  await test.workspace.commitAndPush!(test.request(true));
  expect(test.events).toEqual(['commit:/project/lib', 'push:/project/lib', 'commit:/project', 'push:/project']);
  expect(test.staging).toHaveBeenCalledWith(root, expect.objectContaining({
    selection: { parts: [] }, files: [{ path: 'lib', version: 'link-v2' }],
  }));
  const manual = fixture({ metadata: false, head: staged });
  manual.link.status = 'M ';
  await manual.workspace.commitAndPush!(manual.request(false));
  expect(manual.events).toEqual(['push:/project/lib', 'commit:/project', 'push:/project']);
});

it('keeps line selections scoped to the child and updates only the generated parent reference', async () => {
  const test = fixture({ head: staged });
  await test.workspace.commitAndPush!(test.request(true));
  expect(test.events).toEqual(['commit:/project/lib', 'push:/project/lib', 'commit:/project', 'push:/project']);
  expect(test.staging).toHaveBeenCalledWith(child, expect.objectContaining({
    selection: { parts: [{ path: 'lib.ts', lines: [7], scope: 'unstaged', digest: 'p1' }] },
  }));
  expect(test.staging).toHaveBeenCalledWith(root, expect.objectContaining({
    selection: { parts: [], generatedGitlinks: [{ path: 'lib', index: staged, head: next }] },
    files: [{ path: 'lib', version: 'link-v2' }],
  }));
});

it('rechecks the parent index after network preflight even if the child file has not changed', async () => {
  const test = fixture({ index: original });
  test.sync.mockImplementationOnce(async () => {
    test.link.indexGitlink = checkout; test.link.status = 'MM';
    return { kind: 'done' };
  });
  await expect(test.workspace.commitAndPush!(test.request(true))).rejects.toThrow('filesOrBranches');
  expect(test.staging).not.toHaveBeenCalled();
  expect(test.events).toEqual([]);
});

it('preserves a concurrently changed parent index after a successful child push', async () => {
  const test = fixture({ index: original });
  test.sync.mockImplementation(async (cwd, request) => {
    if (request.action === 'push') {
      test.link.indexGitlink = staged; test.link.status = 'MM';
      test.events.push('push:' + cwd);
    }
    return { kind: 'done' };
  });
  await expect(test.workspace.commitAndPush!(test.request(true))).rejects.toThrow();
  expect(test.events).toEqual(['commit:/project/lib', 'push:/project/lib']);
  expect(test.link.indexGitlink).toBe(staged);
});

it('failed child push cannot auto-select an older staged parent pointer on retry', async () => {
  const test = fixture({ head: staged });
  test.sync.mockImplementation(async (_cwd, request) => {
    if (request.action === 'push') throw new Error('push rejected');
    return { kind: 'done' };
  });
  await expect(test.workspace.commitAndPush!(test.request(true))).rejects.toThrow('push rejected');
  const after = await test.workspace.changes(root);
  expect(test.events).toEqual(['commit:/project/lib']);
  expect(after.pendingSelection).toEqual([]);
  expect(test.link.indexGitlink).toBe(staged);
});

it('invalidates a preview after an implicit parent pointer changes and clears guards on deselection', async () => {
  const test = fixture({ index: original, head: original });
  const mount = createRoot(document.createElement('div'));
  let panel!: RemoteGit;
  function Panel() {
    panel = useRemoteGit({ client: test.workspace, cwd: root, active: true, connected: true });
    return null;
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  try {
    await act(async () => mount.render(<Panel />));
    await act(async () => panel.toggle(panel.changes!.files.find(file => file.path === 'lib/lib.ts')!));
    const before = panel.commitSnapshot();
    expect(before.parentLinks?.[0].index).toBe(original);
    await act(async () => panel.requestFileAction('commit', panel.changes!.files[0]));
    expect(panel.fileAction?.parentLinks).toEqual(before.parentLinks);
    // The child file and both branch tips are unchanged. Only the previously hidden gitlink moved.
    test.link.indexGitlink = staged; test.link.referenceChanged = true; test.link.status = 'MM';
    test.link.version = 'new-index';
    await act(async () => panel.refresh());
    expect(panel.commitSnapshot().parentLinks).not.toEqual(before.parentLinks);
    await expect(test.workspace.commit({ ...before, message: 'old preview' })).rejects.toThrow('filesOrBranches');
    await act(async () => panel.confirmFileAction('single file'));
    expect(panel.error).toContain('filesOrBranches');
    await act(async () => panel.cancelFileAction());
    expect(test.staging).not.toHaveBeenCalled();
    await act(async () => panel.toggle(panel.changes!.files.find(file => file.path === 'lib/lib.ts')!));
    expect(panel.commitSnapshot().parentLinks).toBeUndefined();
    expect(panel.canCommitAndPush).toBe(false);
  } finally { await act(async () => mount.unmount()); vi.unstubAllGlobals(); }
});
