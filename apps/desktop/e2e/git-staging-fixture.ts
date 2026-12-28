import type { GitClient } from '../../../shared/remote-chat/gitTypes';
import type { ReviewCheck } from '../../../shared/remote-chat/taskReview';
import { recordGitFixture } from './git-fixture-environment';
import type { CommitSelection, StagingRequest, StagingResponse } from '../../../shared/remote-chat/gitExtras/staging';

const app = 'src/app.ts';
const header = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n';
const first = '@@ -1,3 +1,3 @@\n const app = {\n-  ready: false,\n+  ready: true,\n };\n';
const second = '@@ -18,1 +18,2 @@\n start(app);\n+console.log(app);\n';

function selected(path: string, selection: CommitSelection) {
  const lines = selection.parts?.find(item => item.path === path)?.lines;
  if (path === app) {
    const all = (header + first + second).split('\n');
    if (lines?.length === 2 && lines.includes(5) && lines.includes(6)) return header + first;
    return lines ? all.filter((_, index) => index <= 3 || lines.includes(index)).join('\n') : all.join('\n');
  }
  return 'diff --git a/' + path + ' b/' + path + '\n@@ -1 +1 @@\n-old\n+staged content\n';
}

export function stagingFixture(client: GitClient): NonNullable<GitClient['staging']> {
  const checks = new Map<string, ReviewCheck[]>();
  client.checks = {
    snapshot: async root => ({
      revision: { id: 'preview-1', branch: 'main', head: 'e950cd31', dirty: true },
      commands: [{ kind: 'test', command: 'npm test' }, { kind: 'lint', command: 'npm run lint' },
        { kind: 'formatCheck', command: 'npm run format:check' }, { kind: 'format', command: 'npm run format' }],
      checks: (checks.get(root) ?? []).map(check => ({ ...check, status: 'passed', output: '7 tests passed.' })),
    }),
    run: async (root, kind, revision) => {
      recordGitFixture('gitCheck', { root, kind, revision });
      const check: ReviewCheck = { kind, command: 'npm test', status: 'running', revision,
        startedAt: 1_750_000_000_000, output: '' };
      checks.set(root, [check]);
      return check;
    },
  };
  const changes = client.changes;
  const edits = new Map<string, { status: string; version: string }>();
  let source = 'const app = {\n  ready: true,\n};\n' + '\n'.repeat(14) + 'start(app);\nconsole.log(app);\n';
  let next = 0;
  client.changes = async cwd => {
    const state = await changes(cwd);
    return { ...state, files: state.files.map(file => ({ ...file, ...edits.get(file.path) })) };
  };
  return async (cwd: string, request: StagingRequest): Promise<StagingResponse> => {
    recordGitFixture('gitStaging', request);
    if (request.action === 'commit') recordGitFixture('gitStagingCommit', request);
    switch (request.action) {
      case 'options': return { kind: 'options', messages: ['feat: adjust toolbar', 'fix: restore session'],
        template: 'fix: ', author: 'Alex <alex@example.invalid>', signed: false };
      case 'source': return { kind: 'source', text: source, revision: String(next), readOnly: false };
      case 'save':
        source = request.text;
        edits.set(request.file.path, { status: ' M', version: 'edited-' + ++next });
        return { kind: 'done' };
      case 'preview': return { kind: 'preview', text: request.files.map(file =>
        selected(file.path, request.selection)).join('\n'), truncated: false, warnings: [] };
      case 'commit': {
        const result = await client.commit({ cwd, ...request });
        return { kind: 'commit', ...result };
      }
      case 'diff': return {
        kind: 'diff', digest: 'staging-' + request.file.version, canEdit: true,
        text: request.file.path === app ? header + first + second
          : request.scope === 'staged' ? selected(request.file.path, {})
            : '@@ -1 +1 @@\n-staged content\n+working content\n',
        canSplit: !request.ignoreWhitespace, truncated: false,
      };
      case 'stage':
      case 'unstage':
        for (const file of request.files) {
          const status = request.part ? 'MM' : request.action === 'stage' ? 'M ' : ' M';
          edits.set(file.path, { status, version: 'edit-' + ++next });
        }
        return { kind: 'done' };
      case 'discard':
        edits.set(request.file.path, { status: ' M', version: 'discard-' + ++next });
        return { kind: 'done' };
    }
  };
}
