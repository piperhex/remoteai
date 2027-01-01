import type { GitClient } from '../../../shared/remote-chat/gitTypes';
import type { GitGroup, GitPr, GitWorktree, WorkspaceCall } from '../../../shared/remote-chat/gitExtras/workspace';
import { stagingFixture, type DiffSample } from './git-staging-fixture';
import { pricing } from './git-folding-fixture';
import { syncFixture } from './git-sync-fixture';
import { timelineFixture } from './git-timeline-fixture';
import { logFixture } from './git-log-fixture';
import { gitFixtureFlags, recordGitFixture, type GitFixtureFlags } from './git-fixture-environment';

const head = 'e950cd31'.padEnd(40, '5');
const text = '@@ -1,2 +1,3 @@\n const app = {\n-  ready: false,\n+  ready: true,\n+  theme: "jade",\n';
const pr: GitPr = {
  number: 42, title: 'Improve Git workspace navigation', author: { login: 'alex' },
  headRefOid: head, baseRefOid: 'c'.repeat(40), state: 'OPEN', isDraft: false,
  url: 'https://example.invalid/team/repo/pull/42',
  baseRefName: 'main', headRefName: 'feature/git', body: 'Review the keyboard controls and spacing.',
  files: [{ path: 'src/app.ts', additions: 2, deletions: 1 }, { path: 'src/theme.css', additions: 8, deletions: 3 }],
  checks: [{ name: 'Build', status: 'SUCCESS' }, { name: 'Tests', status: 'IN_PROGRESS' }],
  notes: [{ author: 'alex', body: 'Keep the compact layout on narrow screens.', path: 'src/app.ts', line: 2 }],
  reviews: [], reviewDecision: 'REVIEW_REQUIRED', mergeable: 'MERGEABLE', moreNotes: false,
};

function tree(branch: string, current = false): GitWorktree {
  return {
    path: current ? 'C:/project' : 'C:/project.worktrees/' + branch, branch, head,
    current, primary: current, locked: false, prunable: false, dirty: current,
  };
}

function workspaceFixture(client: GitClient, params: GitFixtureFlags): WorkspaceCall {
  const saves = [{ id: head, name: 'On main: navigation draft', date: '2026-10-04T08:30:00Z', pinned: false }];
  const trees = [tree('main', true), tree('review-a'), tree('review-b')];
  let groups: GitGroup[] = [];
  let blameReads = 0;
  return async (cwd, request) => {
    recordGitFixture('gitWorkspace', { cwd, ...request });
    switch (request.action) {
      case 'diffBlame': {
        recordGitFixture('gitBlame', { ...request, cwd, reads: ++blameReads });
        if (params.has('noBlame')) throw new Error('client.gitExtras.unsupported');
        if (params.has('staleBlame')) throw new Error('client.gitBlame.changed');
        if (params.has('slowBlame')) await new Promise(resolve => setTimeout(resolve, 500));
        const working = request.side === 'right' && request.target.kind !== 'revision';
        const edits = working ? [6, 16, 18] : [];
        return { kind: 'diffBlame', commits: [
          { hash: '76392ca1'.padEnd(40, 'a'), author: '林月', timezone: '+0800',
            time: Date.parse('2026-10-04T16:30:00+08:00') / 1000, summary: 'Set up the development server' },
          { hash: head, author: 'Alex Chen', timezone: '-0400',
            time: Date.parse('2026-12-18T09:15:00-04:00') / 1000, summary: 'Adjust the server configuration' },
        ], ranges: [
          ...Array.from({ length: 20 }, (_, i) => ({ start: i + 1, count: 1,
            commit: edits.includes(i + 1) ? null : i >= 4 && i < 10 ? 1 : 0 })),
          { start: 21, count: 99_980, commit: 1 },
        ] };
      }
      case 'diffContext': {
        const { target } = request;
        if (target.kind === 'staging' && client.staging) {
          const result = await client.staging(cwd, { action: 'source', file: target.file, head: target.head });
          if (result.kind === 'source') {
            const lines = result.text.split('\n').length - Number(result.text.endsWith('\n'));
            return { kind: 'diffContext', lines, text: result.text };
          }
        }
        if (target.kind === 'revision' && target.path === pricing.path) {
          const lazy = params.has('lazyContext') && request.preview;
          return { kind: 'diffContext', lines: pricing.lines, text: lazy ? undefined : pricing.source };
        }
        throw new Error('client.gitStaging.sourceUnavailable');
      }
      case 'saves': return { kind: 'saves', saves: [...saves] };
      case 'save':
        saves.push({ id: request.shelve ? 'shelf:test' : head + 'a', name: request.input.name,
          date: '2026-10-05T09:10:00Z', pinned: false });
        break;
      case 'savedFiles': return { kind: 'files', files: [{ path: 'src/app.ts', status: 'M', originalPath: null }] };
      case 'acceptPreview':
      case 'treeDiff':
      case 'patch':
      case 'savedDiff':
      case 'pullDiff': return { kind: 'diff', text, truncated: false };
      case 'groups': return { kind: 'groups', groups, version: 'v1' };
      case 'setGroups':
        groups = request.groups;
        return { kind: 'groups', groups, version: 'v2' };
      case 'trees': return { kind: 'trees', trees: [...trees] };
      case 'newTree': trees.push(tree(request.branch)); break;
      case 'treeFiles': return { kind: 'treeFiles', version: 'tree-v1', files: [
        { path: 'src/app.ts', status: 'M', safe: true }, { path: 'README.md', status: 'M', safe: false },
      ] };
      case 'pullRequests': return { kind: 'pullRequests', prs: [pr] };
      case 'pullRequest': return { kind: 'pullRequest', pr };
      case 'prCreateTarget': return { kind: 'prCreateTarget', target: {
        branch: 'main', head, source: 'published/topic', remote: 'origin', sourceRepo: 'team/repo',
        url: 'https://example.invalid/team/repo', base: 'main',
      } };
      case 'patchCheck': return { kind: 'checked', paths: ['src/app.ts'], version: 'patch-v1' };
      default: break;
    }
    recordGitFixture('gitWorkspaceWrite', request);
    return { kind: 'done' };
  };
}

export function workflowFixture(client: GitClient, params: GitFixtureFlags = gitFixtureFlags(), sample?: DiffSample) {
  client.staging = stagingFixture(client, sample);
  client.sync = syncFixture(client, params);
  client.timeline = timelineFixture(client, params);
  if (params.has('gitLog')) logFixture(client);
  client.workspace = workspaceFixture(client, params);
  if (params.has('gitFolding')) {
    client.commitFiles = async () => [{ path: pricing.path, status: 'M', originalPath: null }];
    client.diff = async () => ({ text: pricing.patch, truncated: false });
  }
  return client;
}
