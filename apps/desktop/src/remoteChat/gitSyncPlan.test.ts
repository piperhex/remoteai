import { describe, expect, it, vi } from 'vitest';
import type { GitClient, GitCommitRequest, GitRepositoryEntry } from '../../../../shared/remote-chat/gitTypes';
import type { SyncClient, SyncRepository } from '../../../../shared/remote-chat/gitExtras/sync';
import { validRemoteUrl } from '../../../../shared/remote-chat/gitExtras/sync';
import { preflightPush, pushCommit } from '../../../../shared/remote-chat/gitExtras/pushCommit';
import { createGitWorkspaceClient } from '../../../../shared/remote-chat/gitWorkspaceClient';
import { planCommit, type Plan } from '../../../../shared/remote-chat/gitWorkspaceCommit';
import { workspaceFiles } from '../../../../shared/remote-chat/gitWorkspaceModel';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import { loadPreview } from '../../../../shared/git/sync/previewQueue';
import { fetchForPreview } from '../../../../shared/git/sync/usePreviewFetch';
import {
  confirmedTargets, destination, executeTransfers, prepareTargets, previewKey, pushTarget, ready, validTarget,
  type Ready,
} from '../../../../shared/git/sync/transfer';

const entries: GitRepositoryEntry[] = [
  { root: '/repo', path: '', available: true },
  { root: '/repo/lib', path: 'lib', available: true },
  { root: '/repo/missing', path: 'missing', available: false },
];

function repository(root: string): SyncRepository {
  const branch = root === '/repo' ? 'main' : 'dev';
  return {
    root, branch, head: root + '-head', dirty: false, shallow: false, mappings: [],
    upstream: { remote: 'origin', target: branch },
    remotes: [{ name: 'origin', version: '1', url: '', pushUrl: '', multiple: false }],
    refs: [
      { ref: 'refs/heads/' + branch, name: branch, id: root + '-head', commit: root + '-head',
        kind: 'branch', occupied: false },
      { ref: 'refs/heads/topic', name: 'topic', id: 'abc', commit: 'abc', kind: 'branch', occupied: false },
      { ref: 'refs/remotes/origin/' + branch, name: 'origin/' + branch,
        id: 'upstream', commit: 'upstream', kind: 'remote', occupied: false },
    ],
  };
}

const inspect: SyncClient = async root => ({ kind: 'repository', repository: repository(root) });
async function rows() {
  return prepareTargets({ source: createAsyncGitFixture(), sync: inspect, dialog: { mode: 'push' },
    entries, focused: '/repo/lib' });
}
async function selected() {
  return (await rows()).filter(ready).map(item => ({ ...item, selected: true,
    previewKey: previewKey(item, 'push') }));
}

function plans(rows: Ready[]): Plan[] {
  return rows.map(({ entry, repo }) => ({
    entry, head: repo.head, branch: repo.branch, files: [], references: new Map(),
  }));
}

function request(rows: Ready[]): GitCommitRequest {
  return { cwd: '/repo', head: '/repo-head', message: 'submission', files: [], pushTargets: rows.map(pushTarget) };
}

describe('Git transfer plans', () => {
  it('checks remote URLs before transferring credentials to a different computer', () => {
    for (const address of ['https://host/user/project.git', 'git@host:user/project', 'ssh://git@host:2222/p']) {
      expect(validRemoteUrl(address)).toBe(true);
    }
    for (const address of ['file:///repo', '-oProxyCommand', 'http://host/repo', 'https://token@host/repo',
      'https://user:password@host/repo', 'https://host/ghp_private', 'https://host/a?access_token=hidden',
      'ssh://git:secret@host/repo', 'git@-host:user/repo', 'ext::helper']) {
      expect(validRemoteUrl(address)).toBe(false);
    }
  });

  it('bounds preview concurrency and discards stale projects while they wait', async () => {
    let active = true;
    let release!: () => void;
    const gate = new Promise<void>(resume => { release = resume; });
    const sync = vi.fn<SyncClient>(async () => { await gate; return { kind: 'done' }; });
    const row = (await selected())[0];
    const jobs = Array.from({ length: 10 }, () => loadPreview(sync, row.entry.root, {
      action: 'preview', snapshot: row.repo, incoming: false, skip: 0, destination: destination(row),
    }, () => active));
    expect(sync).toHaveBeenCalledTimes(4);
    active = false; release();
    await Promise.all(jobs);
    expect(sync).toHaveBeenCalledTimes(4);
    await loadPreview(sync, row.entry.root, {
      action: 'preview', snapshot: row.repo, incoming: false, skip: 0, destination: destination(row),
    }, () => true);
    expect(sync).toHaveBeenCalledTimes(5);
  });

  it('starts from the actively browsed repository and never selects a missing checkout', async () => {
    const items = await rows();
    expect(items.map(row => row.selected)).toEqual([false, true, false]);
    expect(confirmedTargets(items, 'push')).toHaveLength(0);
    const chosen = items.filter(ready)[1];
    chosen.previewKey = previewKey(chosen, 'push');
    expect(confirmedTargets(items, 'push')).toHaveLength(0);
    chosen.fetched = { remote: chosen.remote };
    expect(confirmedTargets(items, 'push').map(item => item.entry.root)).toEqual(['/repo/lib']);
    chosen.editing = true;
    expect(confirmedTargets(items, 'push')).toHaveLength(0);
    expect(confirmedTargets(items, 'fetch')).toHaveLength(0);
    chosen.editing = false;
    expect(destination(chosen)).toEqual({ remote: 'origin', version: '1', target: 'dev', expected: 'upstream' });
    chosen.target = 'release';
    expect(confirmedTargets(items, 'push')).toHaveLength(0);
    expect(destination(chosen).expected).toBeNull();
    expect(validTarget(chosen, 'pull')).toBe(false);
    chosen.source = 'topic';
    expect(destination(chosen).source).toEqual({ branch: 'topic', id: 'abc' });
    chosen.source = 'not-a-branch';
    expect(validTarget(chosen, 'push')).toBe(false);
  });

  it.each(['pull', 'update', 'push'] as const)('only confirms the fetched %s tip after preview', async mode => {
    const row = (await selected())[0];
    row.previewKey = previewKey(row, mode);
    const updated = repository(row.repo.root);
    updated.refs[2].id = 'new-tip';
    const sync = vi.fn<SyncClient>(async (_, request) => request.action === 'fetch'
      ? { kind: 'done' } : { kind: 'repository', repository: updated });
    const latest = await fetchForPreview(sync, row.repo, row.repo.remotes[0], () => true);
    expect(sync.mock.calls).toEqual([
      ['/repo', { action: 'fetch', snapshot: { head: '/repo-head', branch: 'main' }, remote: 'origin', version: '1' }],
      ['/repo', { action: 'inspect' }],
    ]);
    if (!latest) throw new Error('Missing refreshed repository');
    row.repo = latest;
    row.fetched = { remote: row.remote };
    expect(destination(row).expected).toBe('new-tip');
    expect(confirmedTargets([row], mode)).toEqual([]);
    row.previewKey = previewKey(row, mode);
    expect(confirmedTargets([row], mode)).toEqual([row]);
    row.fetched.error = 'network';
    expect(confirmedTargets([row], mode)).toEqual([]);
  });

  it('drops queued refreshes and never inspects a closed project after fetch', async () => {
    const repo = repository('/repo');
    let active = false;
    const sync = vi.fn<SyncClient>(async () => { active = false; return { kind: 'done' }; });
    const fetch = () => fetchForPreview(sync, repo, repo.remotes[0], () => active);
    expect(await fetch()).toBeUndefined();
    expect(sync).not.toHaveBeenCalled();
    active = true;
    expect(await fetch()).toBeUndefined();
    expect(sync).toHaveBeenCalledTimes(1);
  });

  it('rejects a changed local checkout or remote address after fetching', async () => {
    const repo = repository('/repo');
    const next = repository('/repo');
    const sync: SyncClient = async (_, request) => request.action === 'fetch'
      ? { kind: 'done' } : { kind: 'repository', repository: next };
    const fetch = () => fetchForPreview(sync, repo, repo.remotes[0], () => true);
    next.head = 'other';
    await expect(fetch()).rejects.toThrow('filesOrBranches');
    next.head = repo.head;
    next.remotes[0].version = '2';
    await expect(fetch()).rejects.toThrow('filesOrBranches');
  });

  it('checks every destination before pushing children then parents', async () => {
    const jobs = await selected();
    const calls: string[] = [];
    await executeTransfers({ mode: 'push', method: 'merge', rows: jobs,
      sync: async (cwd, input) => { calls.push(input.action + ':' + cwd); return { kind: 'done' }; },
      active: () => true, report: vi.fn() });
    expect(calls).toEqual(['checkPush:/repo/lib', 'checkPush:/repo', 'push:/repo/lib', 'push:/repo']);
  });

  it('stops at the first rejected child and reports the unprocessed parent', async () => {
    const writes: string[] = [];
    const statuses: string[] = [];
    await expect(executeTransfers({ mode: 'push', method: 'merge', rows: await selected(),
      sync: async (cwd, input) => {
        if (input.action === 'push') { writes.push(cwd); throw new Error('rejected'); }
        return { kind: 'done' };
      }, active: () => true, report: (cwd, state) => statuses.push(state + ':' + cwd) })).rejects.toThrow('rejected');
    expect(writes).toEqual(['/repo/lib']);
    expect(statuses).toEqual(['working:/repo/lib', 'failed:/repo/lib', 'skipped:/repo']);
  });

  it('does not execute follow-up operations after losing the active project', async () => {
    let active = true;
    const sync = vi.fn<SyncClient>(async () => { active = false; return { kind: 'done' }; });
    await expect(executeTransfers({ mode: 'update', method: 'ffOnly', rows: await selected(), sync,
      active: () => active, report: vi.fn() })).rejects.toThrow('client.gitSync.cancelled');
    expect(sync).toHaveBeenCalledExactlyOnceWith('/repo/lib', expect.objectContaining({
      action: 'pull', method: 'ffOnly', update: true,
    }));
  });

  it('never submits an unconfirmed repository or a stale source during commit and push', async () => {
    const jobs = await selected();
    const sync = vi.fn<SyncClient>(async () => ({ kind: 'done' }));
    const client = { ...createAsyncGitFixture(), sync };
    const plan = plans(jobs);
    const input = request(jobs);
    const switched = request(jobs);
    switched.pushTargets![0].branch = 'other';
    await expect(preflightPush(client, plan, switched)).rejects.toThrow('filesOrBranches');
    await expect(preflightPush(client, plan, request(jobs.slice(1)))).rejects.toThrow('filesOrBranches');
    await expect(preflightPush(client, plan, request([jobs[0], jobs[0]]))).rejects.toThrow('filesOrBranches');
    expect(sync).not.toHaveBeenCalled();
    await preflightPush(client, plan, input);
    expect(sync).toHaveBeenCalledTimes(2);
    await expect(pushCommit(client, plan[0], input, { branch: 'unreviewed', hash: 'next', committed: true }))
      .rejects.toThrow('filesOrBranches');
    expect(sync).toHaveBeenCalledTimes(2);
    await pushCommit(client, plan[0], input, { branch: 'main', hash: 'next', committed: true });
    expect(sync).toHaveBeenLastCalledWith('/repo', { action: 'push', setUpstream: false,
      destination: destination(jobs[0]), snapshot: { head: 'next', branch: 'main' } });
  });

  it('keeps old-host push scoped to the repository displayed in its legacy confirmation', async () => {
    const old = createAsyncGitFixture();
    const action = vi.fn<GitClient['action']>(async () => {});
    const wrapped = createGitWorkspaceClient({ ...old, action, repository: async (cwd, all) =>
      ({ ...await old.repository(cwd), ...(all ? { repositories: entries } : {}) }) }, '/repo').client;
    const state = await wrapped.changes('/repo');
    await wrapped.action({ action: 'push', cwd: '/repo', head: state.head, branch: state.branch });
    expect(action).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ cwd: '/repo' }));
    expect((await wrapped.repository('/repo')).ahead).toBe(2);
  });

  it('includes explicitly attached repositories without creating parent gitlinks', async () => {
    const old = createAsyncGitFixture();
    const independent = [{ ...entries[0] }, { ...entries[1], independent: true }];
    const client = { ...old, changes: async (cwd: string) => {
      const state = await old.changes(cwd);
      if (cwd === '/repo') state.files = [
        { path: 'lib', status: '??', conflict: false, version: 'folder', originalPath: null },
      ];
      return state;
    } };
    const states = await Promise.all(independent.map(async entry => ({
      entry, changes: await client.changes(entry.root),
    })));
    const files = workspaceFiles(states);
    expect(files.find(file => file.path === 'lib')).toBeUndefined();
    const file = files.find(item => item.path === 'lib/src/app.ts')!;
    const result = await planCommit(client, independent, {
      cwd: '/repo', head: states[0].changes.head, message: 'nested', files: [file],
    });
    expect(result.map(row => row.entry.root)).toEqual(['/repo/lib']);
  });
});
