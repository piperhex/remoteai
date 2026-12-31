import type { GitChange, GitClient } from '../../../shared/remote-chat/gitTypes';
import type { ReviewCheck } from '../../../shared/remote-chat/taskReview';
import { gitFixtureFlags, recordGitFixture } from './git-fixture-environment';
import type { CommitSelection, StagingRequest, StagingResponse } from '../../../shared/remote-chat/gitExtras/staging';

const app = 'src/app.ts';
const config = 'config/devServer.js';
const environment = 'config/env.config.js';
export interface DiffSample { text: string; patch: string; ignored: string }

export function gitReferenceFiles(overflow = false): GitChange[] {
  const paths = [config, environment, 'work/tools/preview.dat'];
  if (overflow) paths.push(...Array.from({ length: 24 }, (_, index) => 'src/generated/item-' + index + '.ts'));
  return paths.map((path, index) => ({
    path, version: String(index), status: index === 2 ? '??' : ' M', originalPath: null, conflict: false,
  }));
}

const settings = Array.from({ length: 500 }, (_, index) => 'export const option' + (index + 1) + ' = true;');
const settingsPatch = [
  '@@ -3,7 +3,9 @@', ...settings.slice(2, 5).map(text => ' ' + text),
  '-export const option6 = false;', ...settings.slice(5, 8).map(text => '+' + text),
  ...settings.slice(8, 11).map(text => ' ' + text),
  '@@ -486,7 +488,7 @@', ...settings.slice(487, 490).map(text => ' ' + text),
  '-export const option491 = false;', '+' + settings[490],
  ...settings.slice(491, 494).map(text => ' ' + text), '',
].join('\n');
const serverSource = [
  "import { createServer } from 'node:http';", "import { resolve } from 'node:path';", '',
  'export const config = {', "  host: 'localhost',", '  port: 8080,', '  logging: true,', '  retries: 3,', '};', '',
  'export function startServer() {', "  const root = resolve('public');",
  '  const server = createServer((request, response) => {', '    response.writeHead(200);',
  "    response.end('ready');", '    console.info(request.url);', '  });',
  '  server.listen(config.port, config.host);', '  return server;', '}', '',
].join('\n');
const serverPatch = [
  'diff --git a/' + config + ' b/' + config, '--- a/' + config, '+++ b/' + config,
  '@@ -3,9 +3,8 @@', ' ', ' export const config = {', "   host: 'localhost',", '-  port: 3000,', '+  port: 8080,',
  '   logging: true,', '-  debug: false,', '   retries: 3,', ' };', ' ',
  '@@ -14,7 +13,8 @@', '   const server = createServer((request, response) => {', '     response.writeHead(200);',
  "     response.end('ready');", '+    console.info(request.url);', '   });', '-  server.listen(config.port);',
  '+  server.listen(config.port, config.host);', '   return server;', ' }', '',
].join('\n');
const header = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n';
const first = '@@ -1,3 +1,3 @@\n const app = {\n-  ready: false,\n+  ready: true,\n };\n';
const second = '@@ -18,1 +18,2 @@\n start(app);\n+console.log(app);\n';

function sourceText(path: string) {
  if (path === config) return serverSource;
  if (path === environment) return settings.join('\n') + '\n';
  if (path === app) return 'const app = {\n  ready: true,\n};\n' + '\n'.repeat(14) + 'start(app);\nconsole.log(app);\n';
  return 'working content\n';
}

function comparison(path: string, staged: boolean, saved?: string) {
  if (!staged && saved !== undefined && path === config) {
    const before = serverSource.replace('8080', '3000').replace('  retries', '  debug: false,\n  retries')
      .replace('    console.info(request.url);\n', '').replace(', config.host', '').split('\n').slice(0, -1);
    const after = saved.replace(/\r\n/g, '\n').split('\n');
    if (after.at(-1) === '') after.pop();
    return ['@@ -1,' + before.length + ' +1,' + after.length + ' @@',
      ...before.map(line => '-' + line), ...after.map(line => '+' + line), ''].join('\n');
  }
  if (path === config) return serverPatch;
  if (path === environment) return settingsPatch;
  if (path === app) return header + first + second;
  return staged ? selected(path, {}) : '@@ -1 +1 @@\n-staged content\n+working content\n';
}

function selected(path: string, selection: CommitSelection) {
  const lines = selection.parts?.find(item => item.path === path)?.lines;
  if (path === app) {
    const all = (header + first + second).split('\n');
    if (lines?.length === 2 && lines.includes(5) && lines.includes(6)) return header + first;
    return lines ? all.filter((_, index) => index <= 3 || lines.includes(index)).join('\n') : all.join('\n');
  }
  return 'diff --git a/' + path + ' b/' + path + '\n@@ -1 +1 @@\n-old\n+staged content\n';
}

export function stagingFixture(
  client: GitClient,
  sample = (globalThis as { gitDiffSample?: DiffSample }).gitDiffSample,
): NonNullable<GitClient['staging']> {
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
  const sources = new Map<string, string>();
  const flags = gitFixtureFlags();
  if (sample) sources.set(environment, sample.text);
  if (flags.has('windowsSource')) sources.set(config, serverSource.replace(/\n/g, '\r\n'));
  let next = 0;
  client.changes = async cwd => {
    const state = await changes(cwd);
    return { ...state, files: state.files.map(file => ({ ...file, ...edits.get(file.path) })) };
  };
  return async (cwd: string, request: StagingRequest): Promise<StagingResponse> => {
    recordGitFixture('gitStaging', request);
    if (request.action === 'commit') recordGitFixture('gitStagingCommit', request);
    if (request.action === 'stage' && request.part) recordGitFixture('gitStagingPart', request.part);
    if (sample && request.action === 'diff' && request.file.path === environment) {
      return {
        kind: 'diff', text: request.ignoreWhitespace ? sample.ignored : sample.patch,
        digest: request.ignoreWhitespace ? 'filtered' : 'original', truncated: false,
        canEdit: !flags.has('noSource'), canSplit: !request.ignoreWhitespace,
      };
    }
    switch (request.action) {
      case 'options': return { kind: 'options', messages: ['feat: adjust toolbar', 'fix: restore session'],
        template: 'fix: ', author: 'Alex <alex@example.invalid>', signed: false };
      case 'source': return { kind: 'source', text: sources.get(request.file.path) ?? sourceText(request.file.path),
        revision: String(next), readOnly: flags.has('readOnlySource') };
      case 'save': {
        const { path, version } = request.file;
        const edit = edits.get(path);
        if (flags.has('failSave') || flags.has('readOnlySource') || request.revision !== String(next)
          || (edit && version !== edit.version)) {
          throw new Error('client.projectBrowser.thisFileChangedElsewhereCopyYourEditsBeforeReloadingIt');
        }
        if (flags.has('slowSave')) await new Promise(resolve => setTimeout(resolve, 350));
        sources.set(path, request.text);
        edits.set(path, { status: ' M', version: 'edited-' + ++next });
        recordGitFixture('gitSaved', request);
        return flags.has('legacySave') ? { kind: 'done' }
          : { kind: 'done', saved: { revision: String(next), version: 'edited-' + next } };
      }
      case 'preview': return { kind: 'preview', text: request.files.map(file =>
        selected(file.path, request.selection)).join('\n'), truncated: false, warnings: [] };
      case 'commit': {
        const result = await client.commit({ cwd, ...request });
        return { kind: 'commit', ...result };
      }
      case 'diff': return {
        kind: 'diff', digest: 'staging-' + request.file.version, canEdit: !flags.has('noSource'),
        text: flags.has('clippedPatch') ? serverPatch.split('@@ -14')[0]
          : comparison(request.file.path, request.scope === 'staged',
            edits.has(request.file.path) ? sources.get(request.file.path) : undefined),
        canSplit: !request.ignoreWhitespace && !flags.has('clippedPatch'), truncated: flags.has('clippedPatch'),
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
