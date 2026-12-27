import { afterEach, expect, it } from 'vitest';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentPermissionRequest } from '@getpaseo/protocol/agent-types';
import { AccountBridge } from './bridge';
import { refreshBridgeSessions } from './bridgeSessions';
import { timelineEntry } from './mapping';
import { CliWorkspaces } from './workspaces';

const prefix = 'mcp_remoteai_project_';
const declarations = (names: string[]) => names.map(name => ({ name: prefix + name }));
const reads = ['project_list', 'project_read'];
const cleanup: (() => Promise<unknown>)[] = [];
const target = { url: 'http://127.0.0.1:1', token: 'gui-only-token' };

afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture(readOnly = false) {
  const root = await mkdtemp(join(tmpdir(), 'remoteai-gemini-project-'));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const bridge = new AccountBridge(root, target);
  cleanup.push(() => bridge.close());
  await bridge.start();
  const spaces = new CliWorkspaces(root);
  const cwd = await spaces.directory(undefined, true);
  const id = await bridge.route('model', 'high', { cwd, readOnly });
  return { root, bridge, spaces, cwd, id, project: bridge.project(id)! };
}

it('limits workspace trust to a new private directory and never grants trust to a real project or link', async () => {
  const { bridge, spaces, id, cwd, root } = await fixture();
  const env = bridge.environment('gemini', id);
  expect(env.GEMINI_CLI_HOME).not.toBe(bridge.environment('gemini').GEMINI_CLI_HOME);
  expect(bridge.environment('gemini')).not.toHaveProperty('GEMINI_CLI_TRUSTED_FOLDERS_PATH');
  expect(JSON.parse(await readFile(env.GEMINI_CLI_TRUSTED_FOLDERS_PATH, 'utf8'))).toEqual({ [cwd]: 'TRUST_FOLDER' });
  expect(await readdir(cwd)).toEqual([]);
  const linked = join(await spaces.directory(), 'chat-Abc123');
  const outside = await mkdtemp(join(root, 'chat-'));
  await symlink(outside, linked, 'junction');
  await writeFile(join(cwd, 'user-project.txt'), 'local');
  for (const path of [outside, linked, cwd, await spaces.directory()]) {
    await expect(bridge.route('model', '', { cwd: path, readOnly: false })).rejects.toThrow('projectUnavailable');
  }
});

it('keeps a private Gemini profile when changing models and restarting', async () => {
  const { bridge, id, cwd, root } = await fixture(true);
  const env = bridge.environment('gemini', id);
  await bridge.update(id, 'next', 'medium');
  expect(bridge.selection(id)).toEqual({ model: 'next', effort: 'medium' });
  await bridge.close();
  const agents = join(root, 'agents');
  await mkdir(agents);
  const file = join(agents, 'gemini.json');
  const record = { provider: 'gemini', cwd,
    labels: { remoteai: 'cli-gui', remoteaiProject: 'bound', remoteaiRoute: id } };
  await writeFile(file, JSON.stringify(record));
  const restarted = new AccountBridge(root, target);
  cleanup.push(() => restarted.close());
  await restarted.start();
  await refreshBridgeSessions(agents, restarted);
  const restored = JSON.parse(await readFile(file, 'utf8'));
  expect(restored.launchEnv).toMatchObject({ GEMINI_CLI_HOME: env.GEMINI_CLI_HOME,
    GEMINI_CLI_TRUSTED_FOLDERS_PATH: env.GEMINI_CLI_TRUSTED_FOLDERS_PATH });
  expect(restarted.project(id)?.workspace).toEqual({ cwd, readOnly: true });
  await writeFile(file, JSON.stringify({ ...record, cwd: root }));
  await expect(refreshBridgeSessions(agents, restarted)).rejects.toThrow('projectUnavailable');
  await writeFile(file, JSON.stringify({ ...record, labels: { ...record.labels, remoteaiProject: undefined } }));
  await expect(refreshBridgeSessions(agents, restarted)).rejects.toThrow('projectUnavailable');
});

it('rejects local, invented and undeclared tools on both sides of the Gemini account bridge', async () => {
  const { project } = await fixture();
  const tools = [...declarations([...reads, 'project_edit', 'browser_list', 'browser_extra']),
    { name: 'run_shell_command' }, { name: 'mcp_other_project_read' }];
  const body = { system: 'base', tools };
  const filter = project.restrict(body);
  expect(body.tools).toEqual(declarations([...reads, 'project_edit', 'browser_list']));
  expect(body.system).toContain('Only use the remoteai_project tools');
  expect(() => project.restrict({ tools: [{ name: 'read_file' }] })).toThrow('projectUnavailable');
  for (const name of ['run_shell_command', 'write_file', prefix + 'project_execute', prefix + 'browser_extra']) {
    await expect(filter([{ functionCall: { name, args: {} } }])).rejects.toThrow('projectUnavailable');
  }
  const classifier = { system: 'classify', tools: [] };
  const none = project.restrict(classifier);
  expect(classifier.system).toBe('classify');
  await expect(none([{ functionCall: { name: prefix + 'project_list' } }])).rejects.toThrow('projectUnavailable');
  const disabled = project.restrict({ tools, tool_choice: { type: 'none' } });
  await expect(disabled([{ functionCall: { name: prefix + 'project_list' } }])).rejects.toThrow('projectUnavailable');
});

it('limits plans to the reader even if a CLI advertises writes, commands and browser tools', async () => {
  const { project } = await fixture(true);
  const denied = ['project_edit', 'project_execute', 'browser_list', 'project_write'];
  const body = { tools: declarations([...reads, ...denied]), system: 'base' };
  const guard = project.restrict(body);
  expect(body.tools).toEqual(declarations(reads));
  expect(body.system).toContain('Read-only plan');
  for (const name of denied) {
    await expect(guard([{ functionCall: { name: prefix + name, args: {} } }])).rejects.toThrow('projectUnavailable');
  }
});

function pending(tool: string, id: string): AgentPermissionRequest {
  const toolCallId = prefix + tool + '__' + id;
  const mcp = { server_name: 'remoteai_project', tool_name: tool };
  return { provider: 'acp', name: 'other', title: 'untrusted label', id: 'approval', kind: 'tool',
    actions: [
      { id: 'proceed_always_server', label: 'always', behavior: 'allow' },
      { id: 'proceed_always_tool', label: 'always', behavior: 'allow' },
      { id: 'proceed_once', label: 'one', behavior: 'allow' }, { id: 'cancel', label: 'reject', behavior: 'deny' },
    ],
    metadata: { toolCallId, rawRequest: { options: [{ kind: 'allow_once', optionId: 'proceed_once' }],
      toolCall: { toolCallId, _meta: { 'gemini-cli': { mcp } } } } } };
}

it('uses authenticated call arguments for one-time approval and only shows edits after a confirmed write', async () => {
  const { project, bridge, id } = await fixture();
  const guard = project.restrict({ tools: declarations([...reads, 'project_edit']) });
  const args = { path: 'docs/note.md', oldText: 'old', text: 'new', revision: 'before' };
  const call = { id: 'reused', name: prefix + 'project_edit', args };
  const second = { ...call, args: { ...args, text: 'next' } };
  await guard([{ functionCall: call }, { functionCall: second }]);
  expect(second.id).not.toBe(call.id);
  const request = pending('project_edit', call.id);
  const restored = bridge.project(id)!;
  const approval = await restored.permission(request);
  expect(approval.title).toBe('mcp__remoteai_project__project_edit');
  expect(approval.description).toBe('docs/note.md\n- old\n+ new');
  expect(approval.actions.map(item => item.id)).toEqual(['proceed_once', 'cancel']);
  const other = await fixture();
  expect((await other.project.permission(request)).actions.map(item => item.id)).toEqual(['cancel']);
  const mismatch = pending('project_edit', call.id);
  mismatch.metadata!.rawRequest = pending('project_edit', second.id).metadata!.rawRequest;
  expect((await restored.permission(mismatch)).actions.map(item => item.id)).toEqual(['cancel']);
  const item = { type: 'tool_call', status: 'completed', callId: call.name + '__' + call.id, error: null,
    name: 'other', detail: { type: 'plain_text', text: '{"revision":"after","path":"docs/note.md"}' } } as const;
  expect(timelineEntry(await restored.timeline(item), 1, 1).changes?.[0].diff).toBe('@@ @@\n-old\n+new');
  const failed = await restored.timeline({ ...item, status: 'failed', error: 'conflict' });
  expect(timelineEntry(failed, 1, 1).changes).toBeUndefined();
});

it('keeps browser fields, query strings and credentials out of the approval record', async () => {
  const { project } = await fixture();
  const guard = project.restrict({ tools: declarations([...reads, 'browser_fill', 'browser_open']) });
  const input = { name: prefix + 'browser_fill', id: 'input', args: { tabId: 3, value: 'form-secret' } };
  const open = { name: prefix + 'browser_open', id: 'open', args: { url: 'https://name:secret@site.test/a?secret' } };
  await guard([{ functionCall: input }, { functionCall: open }]);
  expect((await project.permission(pending('browser_fill', input.id))).description).toBe('browser_fill · #3');
  const prompt = await project.permission(pending('browser_open', open.id));
  expect(prompt.description).toBe('browser_open · https://site.test/a');
  const calls = join(project.environment().GEMINI_CLI_HOME, 'calls');
  for (const file of await readdir(calls)) expect(await readFile(join(calls, file), 'utf8')).not.toContain('secret');
});
