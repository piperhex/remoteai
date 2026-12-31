import type { GitClient, GitCommit } from '../../../shared/remote-chat/gitTypes';
import type { TimelineRequest } from '../../../shared/remote-chat/gitExtras/timeline';
import { gitFixtureFlags, recordGitFixture, type GitFixtureFlags } from './git-fixture-environment';

const demoDiff = {
  text: 'diff --git a/notes.txt b/notes.txt\n--- a/notes.txt\n+++ b/notes.txt\n@@ -1 +1 @@\n-old note\n+Project notes\n',
  truncated: false,
};

/** In-memory history data including a deep match and a non-text conflict. */
export function timelineFixture(client: GitClient, params: GitFixtureFlags = gitFixtureFlags())
  : NonNullable<GitClient['timeline']> {
  let conflict = params.has('timelineConflict');
  const clean = params.has('timelineClean');
  const binary = 'assets/logo.png';
  const read = client.changes;
  const calls: { cwd: string; request: TimelineRequest }[] = [];
  const resolved = new Set(['src/app.ts']);
  if (conflict || clean) client.changes = async cwd => {
    const state = await read(cwd);
    const active = !resolved.has(binary);
    return { ...state, integration: conflict ? { kind: 'rebase', version: 'integration' } : null,
      files: conflict ? [{ path: binary, originalPath: null, status: active ? 'UU' : 'M ', conflict: active,
        version: 'file' }] : [] };
  };
  if (conflict) client.conflict = async () => { throw new Error('client.gitConflict.unsupported'); };
  return async (cwd, request) => {
    calls.push({ cwd, request });
    recordGitFixture('gitTimeline', calls);
    const rows = (await client.history(cwd, 0)).commits;
    const target: GitCommit = { ...rows[0], hash: 'b'.repeat(40), parents: [rows[1].hash],
      subject: '修复项目搜索', author: 'Alice' };
    const commits = [target, ...rows];
    const fileCommits = [1, 2].map(id => ({ ...target, hash: String(id).repeat(40),
      author: id === 1 ? 'Alice 中文' : 'Bob', subject: id === 1 ? '更新项目说明' : '创建项目说明' }));
    switch (request.action) {
      case 'unpicked': return { kind: 'unpicked', hashes: [target.hash] };
      case 'search': {
        const { text, author } = request.filters;
        const found = commits.filter(row => (!text || row.subject.includes(text) || row.hash.startsWith(text))
          && (!author || row.author.includes(author)));
        return { kind: 'history', history: { commits: found.slice(request.skip), hasMore: false } };
      }
      case 'resolve': {
        const commit = commits.find(row => row.hash.startsWith(request.target)) ?? target;
        return { kind: 'resolved', commit };
      }
      case 'details': {
        const commit = commits.find(row => row.hash === request.commit) ?? rows[0];
        return { kind: 'details', details: { commit, message: commit.subject + '\n\n更新搜索结果和历史记录。',
          branches: ['main', 'origin/main'] } };
      }
      case 'compare': return { kind: 'diff', diff: demoDiff };
      case 'fileHistory': return { kind: 'fileHistory', head: rows[0].hash,
        baseline: 'Earlier notes\nFind this sentence\nA plain text paragraph\n\nSecond paragraph\nAnother line\n',
        history: { commits: request.range ? fileCommits.slice(0, 1) : fileCommits, hasMore: false },
        link: 'https://github.com/example/project/blob/main/notes.txt' };
      case 'revisionFile': return { kind: 'revisionFile', path: 'notes.txt', truncated: false,
        commit: request.previous ? fileCommits[1] : fileCommits.find(row => row.hash === request.commit) ?? fileCommits[0],
        text: request.previous ? 'old note' : 'Project notes', diff: demoDiff };
      case 'plan': return { kind: 'plan', commits: [rows[2], rows[1], rows[0]] };
      case 'conflicts': return { kind: 'conflicts', state: {
        version: 'state', integration: 'rebase', affected: [binary, 'src/app.ts'],
        unresolved: resolved.has(binary) ? [] : [binary], resolved: [...resolved],
        selected: request.path ? { path: request.path, ours: true, theirs: true, version: 'selection' } : null,
      } };
      case 'apply': return { kind: 'done', backup: rows[0].hash };
      case 'integration': conflict = false; return { kind: 'done' };
      case 'acceptSide': resolved.add(request.path); return { kind: 'done' };
      case 'reopen': resolved.delete(request.path); return { kind: 'done' };
    }
  };
}
