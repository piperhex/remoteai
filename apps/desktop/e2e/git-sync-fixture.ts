import type { GitClient } from '../../../shared/remote-chat/gitTypes';
import type { SyncClient, SyncRepository, SyncRequest } from '../../../shared/remote-chat/gitExtras/sync';
import { FETCHED_TIP, recordGitFixture, type GitFixtureFlags } from './git-fixture-environment';
import { gitProjectFixture } from '../../../shared/testing/gitProjectFixture';
import { getGuiToolWatch, withGuiToolWatch } from '../../../shared/remote-chat/toolUpdates';

const FIXTURE_REMOTE = 'https://example.invalid/project.git';

/** All write operations stay in memory. The recorded calls expose accidental cross-repository writes. */
export function syncFixture(client: GitClient, params: GitFixtureFlags): GitClient['sync'] {
  let initialized = !params.has('syncNewFolder');
  const project = gitProjectFixture(() => { initialized = true; });
  const baseRepository = client.repository;
  const records = new Map<string, SyncRepository>();
  const calls: { cwd: string; request: SyncRequest }[] = [];
  const projectActions: { action: string; cwd: string; job?: string }[] = [];
  let failFetch = params.has('syncFetchError');
  client.repository = async (cwd, discover) => {
    if (!initialized) throw new Error('client.git.thisFolderIsNotAGitRepository');
    const repository = await baseRepository(cwd, discover);
    return { ...repository, syncVersion: 1, ...(params.has('syncUnpublished') ? { upstream: null } : {}),
      ...(params.has('syncMany') && { branches: [...repository.branches, ...Array.from({ length: 48 }, (_, i) => ({
        name: 'feature/review-' + i, ref: 'refs/heads/feature/review-' + i, remote: false, occupied: false,
      }))] }) };
  };
  async function inspect(root: string) {
    const state = await client.changes(root);
    const { head, branch } = state;
    const old = records.get(root);
    if (old) return { ...old, head, branch };
    const url = params.has('legacyProject') ? 'https://example.org/studio/legacy-reconnect.git' : FIXTURE_REMOTE;
    const remote = { name: 'origin', url, pushUrl: url, version: 'r1', multiple: false };
    const unpublished = params.has('syncUnpublished');
    const { commits } = await client.history(root, 0);
    const result: SyncRepository = {
      root, head, branch, dirty: true, shallow: params.has('syncShallow'), mappings: [],
      remotes: params.has('syncNoRemote') ? [] : [remote],
      upstream: unpublished || !branch ? null : { remote: 'origin', target: branch },
      refs: [
        ...[branch ?? 'main', 'feature/git', 'review', 'release'].map((name, index) => ({
          name, ref: 'refs/heads/' + name, id: commits[index % 3].hash, commit: commits[index % 3].hash,
          occupied: name === 'release', kind: 'branch' as const,
        })),
        ...['develop', ...(unpublished || !branch ? [] : [branch])].map(name => ({
          name: 'origin/' + name, ref: 'refs/remotes/origin/' + name,
          id: commits[1].hash, commit: commits[1].hash, occupied: false, kind: 'remote' as const,
        })),
        { name: 'v1.0', ref: 'refs/tags/v1.0', id: commits[2].hash, commit: commits[2].hash,
          occupied: false, kind: 'tag' },
      ],
    };
    if (params.has('syncMany')) {
      result.refs.push(...Array.from({ length: 48 }, (_, i) => ({
        name: 'feature/review-' + i, ref: 'refs/heads/feature/review-' + i,
        id: commits[i % 3].hash, commit: commits[i % 3].hash, occupied: false, kind: 'branch' as const,
      })));
      result.remotes.push({ ...remote, name: 'backup', version: 'r2' });
    }
    records.set(root, result);
    return result;
  }
  return withGuiToolWatch<SyncClient>(async (cwd, request) => {
    if (['startProject', 'projectStatus', 'cancelProject'].includes(request.action)) {
      // Do not capture credentials in the fixture's call log.
      projectActions.push({ cwd, action: request.action, ...('job' in request && { job: request.job }) });
      recordGitFixture('gitProjectActions', projectActions);
      return project(cwd, request);
    }
    if (request.action === 'inspect') {
      const value = await inspect(cwd);
      const repository = typeof structuredClone === 'function' ? structuredClone(value)
        : JSON.parse(JSON.stringify(value)) as SyncRepository;
      return { kind: 'repository', repository };
    }
    if (request.action === 'scan') return { kind: 'candidates', paths: ['components/editor'], limited: false };
    if (request.action === 'preview') {
      if (params.has('syncLatest') && request.destination.expected !== FETCHED_TIP) {
        return { kind: 'preview', commits: [], total: 0, hasMore: false, diverged: false };
      }
      const commits = (await client.history(cwd, 0)).commits.slice(0, request.incoming ? 1 : 2);
      return { kind: 'preview', commits, total: commits.length, hasMore: false, diverged: false };
    }
    if (request.action === 'compare') {
      if (request.path) return { kind: 'diff', ...await client.diff(cwd, request.path) };
      return { kind: 'files', files: [{ path: 'src/app.ts', originalPath: null, status: 'M' }] };
    }
    calls.push({ cwd, request });
    recordGitFixture('gitSyncCalls', calls);
    if (request.action === 'init' || request.action === 'clone') {
      initialized = true;
      return { kind: 'done' };
    }
    const repo = await inspect(cwd);
    if (request.action === 'push' && params.has('syncRejected')) throw new Error('client.gitSync.needsPull');
    if (request.action === 'push' && request.setUpstream) repo.upstream = request.destination;
    if (request.action === 'addRemote') repo.remotes.push({
      name: request.name, version: 'r2', url: request.url, pushUrl: request.url, multiple: false,
    });
    if (request.action === 'removeRemote') repo.remotes = repo.remotes.filter(item => item.name !== request.remote);
    if (request.action === 'editRemote') repo.remotes = repo.remotes.map(item => item.name === request.remote
      ? { ...item, url: request.url, pushUrl: request.url, version: 'r3' } : item);
    if (request.action === 'createBranch' || request.action === 'createTag' || request.action === 'restore') {
      const ref = request.action === 'restore' ? request.reference : request.action === 'createTag'
        ? 'refs/tags/' + request.tag : 'refs/heads/' + request.branch;
      const id = request.action === 'restore' ? request.id : request.from;
      repo.refs.unshift({ ref, id, commit: id, occupied: false, name: ref.split('/').slice(2).join('/'),
        kind: ref.startsWith('refs/tags/') ? 'tag' : 'branch' });
    }
    if (request.action === 'deleteTag' || request.action === 'deleteBranch') {
      const ref = request.action === 'deleteTag' ? 'refs/tags/' + request.tag : 'refs/heads/' + request.branch;
      repo.refs = repo.refs.filter(item => item.ref !== ref);
    }
    if (request.action === 'renameBranch') repo.refs = repo.refs.map(item =>
      item.ref === 'refs/heads/' + request.branch ? { ...item, ref: 'refs/heads/' + request.name,
        name: request.name } : item);
    if (request.action === 'mapRepository') repo.mappings = request.include ? [...repo.mappings, request.path]
      : repo.mappings.filter(path => path !== request.path);
    if (request.action === 'fetch') {
      if (failFetch) {
        failFetch = false;
        throw new Error('client.git.theRemoteOperationFailedCheckTheComputerSConnectionAnd');
      }
      if (params.has('syncWait') && request.remote === 'origin') {
        await new Promise<void>(resolve => window.addEventListener('release-fetch', () => resolve(), { once: true }));
      }
      if (request.full) repo.shallow = false;
      if (params.has('syncLatest') && repo.branch) {
        const name = request.remote + '/' + repo.branch;
        const ref = 'refs/remotes/' + name;
        repo.refs = repo.refs.filter(item => item.ref !== ref);
        repo.refs.push({ name, ref, id: FETCHED_TIP, commit: FETCHED_TIP, kind: 'remote', occupied: false });
      }
    }
    records.set(cwd, repo);
    return { kind: 'done' };
  }, getGuiToolWatch(project));
}
