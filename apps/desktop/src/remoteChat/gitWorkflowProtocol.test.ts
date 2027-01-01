// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '../api/backend';
import { ChatOperations } from './operations';
import { guiToolRequest } from './guiTools';
import { isAgentCommand } from './agentCommandProtocol';
import { projectOperation } from './projectRelay';
import { createGuiToolsClient } from '../../../../shared/remote-chat/guiTools';
import { createGitWorkspaceClient } from '../../../../shared/remote-chat/gitWorkspaceClient';
import { GIT_WORKFLOW, gitWorkflowRead } from '../../../../shared/remote-chat/gitExtras/protocol';
import { reviewRows } from '../../../../shared/git/workspace/prModel';
import { ChatRpc } from '../../../../shared/remote-chat/rpc';
import type { RpcMessage } from '../../../../shared/remote-chat/protocol';

vi.mock('../api/backend', () => ({ isDesktopApp: true, hasLocalBackend: true, isHostedWebApp: false, invoke: vi.fn() }));
vi.mock('../../../../shared/platform/localBackend', async () => await import('../api/backend'));
vi.mock('../pages/codexGui/session', () => ({ getGuiController: () => ({
  getSnapshot: () => ({}), setWorkspaceBusy: vi.fn(),
}) }));

const cwd = 'C:/project';
const deviceId = '12341234-aaaa-bbbb-cccc-010203040506';
const workflow = (tool: string, action: string) => ({ operation: GIT_WORKFLOW, tool, cwd, request: { action } });
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

it('keeps every Git mutation on the authenticated, deduplicated command path', () => {
  for (const [tool, action] of [['workspace', 'applyPatch'], ['staging', 'commit'], ['timeline', 'acceptSide'],
    ['sync', 'push'], ['sync', 'startProject'], ['sync', 'cancelProject'],
    ['checks', 'run'], ['workspace', 'prMerge'], ['workspace', 'manageTree'],
    ['unknown', 'inspect'], ['sync', 'unsupported'], ['workspace', 'acceptFiles']]) {
    const input = workflow(tool, action);
    expect(gitWorkflowRead(input)).toBe(false);
    expect(isAgentCommand('request', input)).toBe(true);
    expect(isAgentCommand('request', { operation: 'agentProjectForward', deviceId, input })).toBe(true);
    expect(projectOperation({ deviceId, input })).toEqual({ deviceId, input });
  }
  expect(gitWorkflowRead({ ...workflow('sync', 'inspect'), operation: 'other' })).toBe(false);
  expect(gitWorkflowRead(workflow('__proto__', 'inspect'))).toBe(false);
});

it('recognizes queries without weakening replay checks for other operations', () => {
  for (const [tool, action] of [['workspace', 'trees'], ['workspace', 'acceptPreview'], ['timeline', 'fileHistory'],
    ['sync', 'preview'], ['sync', 'projectStatus'], ['staging', 'diff'], ['workspace', 'diffContext'],
    ['workspace', 'diffBlame'], ['checks', 'snapshot'], ['timeline', 'unpicked']]) {
    const input = workflow(tool, action);
    expect(gitWorkflowRead(input)).toBe(true);
    expect(isAgentCommand('request', input)).toBe(false);
  }
});

it('routes all typed domains to the selected checkout and a fixed command, including review checks', async () => {
  const calls: object[] = [];
  const client = createGuiToolsClient(async <T>(input: object) => {
    calls.push(input);
    return await guiToolRequest(input as Record<string, unknown>) as T;
  });
  const git = createGitWorkspaceClient(client.git, cwd).client;
  const child = cwd + '/child';
  await git.staging!(child, { action: 'options' });
  await git.timeline!(child, { action: 'search', filters: { author: 'Alex' }, skip: 80 });
  await git.workspace!(child, { action: 'trees' });
  await git.sync!(child, { action: 'inspect' });
  await git.checks!.snapshot(child);
  await git.checks!.run(child, 'lint', 'rev');
  await client.projectBrowser.timeline!(child, { action: 'fileHistory', path: 'main.ts', skip: 0 });
  await git.timeline!(child, { action: 'unpicked', branch: 'origin/topic' });
  for (const call of calls) expect(call).toMatchObject({ operation: GIT_WORKFLOW, cwd: child });
  expect(vi.mocked(invoke).mock.calls.map(([name]) => name)).toEqual(Array(8).fill('codex_gui_git_tool'));
  expect(invoke).toHaveBeenNthCalledWith(8, 'codex_gui_git_tool', {
    request: { cwd: child, operation: 'timeline', request: { action: 'unpicked', branch: 'origin/topic' } },
  });
  expect(invoke).toHaveBeenNthCalledWith(1, 'codex_gui_git_tool', {
    request: { cwd: child, operation: 'staging', request: { action: 'options' } },
  });
  expect(invoke).toHaveBeenNthCalledWith(6, 'codex_gui_git_tool', {
    request: { cwd: child, operation: 'review', action: 'run', check: 'lint', revision: 'rev' },
  });
});

it('rejects foreign commands or arbitrary task review actions before invoking native code', async () => {
  for (const input of [workflow('terminal', 'exec'), workflow('checks', 'createPullRequest'),
    workflow('settings', 'read'), { ...workflow('sync', 'inspect'), tool: ['sync'] }]) {
    await expect(guiToolRequest(input)).rejects.toThrow('client.gitExtras.unsupported');
  }
  expect(invoke).not.toHaveBeenCalled();
});

it('deduplicates writes and refuses a different payload bound to the same request id', async () => {
  const ops = new ChatOperations();
  const request = { id: 'save', kind: 'request' as const, method: 'request' as const,
    body: workflow('workspace', 'save') };
  vi.mocked(invoke).mockResolvedValue({ kind: 'done' });
  const [once, retry] = await Promise.all([ops.execute(request, 'relay', 'account'), ops.execute(request, 'direct', 'account')]);
  expect(once.data).toEqual({ kind: 'done' });
  expect(retry.data).toEqual(once.data);
  await expect(ops.execute({ ...request, body: workflow('sync', 'push') }, 'relay', 'account')).rejects.toThrow();
  expect(invoke).toHaveBeenCalledTimes(1);
});

it('routes login before a directory is chosen and does not retain credentials for retries', async () => {
  const ops = new ChatOperations();
  const token = 'fixture-authentication-data';
  const body = { operation: GIT_WORKFLOW, tool: 'sync', cwd: '', request: {
    action: 'startProject', task: { kind: 'login', server: 'https://gitlab.com', provider: 'gitlab', token },
  } };
  const request = { id: 'login', kind: 'request' as const, method: 'request' as const, body };
  const reply = { kind: 'project', reply: { kind: 'started', job: 'job' } };
  vi.mocked(invoke).mockResolvedValue(reply);
  const first = await ops.execute(request, 'relay', 'account');
  const retry = await ops.execute(request, 'direct', 'account');
  expect(first.data).toEqual(reply);
  expect(retry.data).toEqual(reply);
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith('codex_gui_git_tool', {
    request: { operation: 'sync', cwd: '', request: body.request },
  });
  expect(JSON.stringify([...ops['cache']])).not.toContain(token);
  const changed = { ...body.request, task: { ...body.request.task, token: token + '-different' } };
  await expect(ops.execute({ ...request, body: { ...body, request: changed } }, 'direct', 'account'))
    .rejects.toThrow('Request id reused');
});

it('allows slow Git workflows to finish across reconnect-safe RPC deadlines', async () => {
  vi.useFakeTimers();
  const sent: RpcMessage[] = [];
  const rpc = new ChatRpc({ prefix: 'git', send: async value => { sent.push(value); }, event() {} });
  const pending = rpc.request('request', workflow('sync', 'clone'));
  await vi.advanceTimersByTimeAsync(125_000);
  rpc.receive({ kind: 'response', id: (sent[0] as { id: string }).id, data: { kind: 'done' } });
  await expect(pending).resolves.toEqual({ kind: 'done' });
  rpc.close();
});

it('locates PR comments on the correct side through independent hunks', () => {
  const patch = '@@ -10 +12 @@\n-old\n+new\n@@ -18,2 +20 @@\n same\n-later';
  expect(reviewRows(patch, 'README.md').flatMap(row => row.line ? [row.line] : [])).toEqual([
    { path: 'README.md', line: 10, side: 'LEFT' },
    { path: 'README.md', line: 12, side: 'RIGHT' },
    { path: 'README.md', line: 19, side: 'LEFT' },
  ]);
});
