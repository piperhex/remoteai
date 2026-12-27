import { resolve } from 'node:path';
import { expect, it, vi } from 'vitest';
import { CliController } from '../../../shared/cli-gui/controller';
import { projectKey, projectLocation, projectRelative, PROJECT_PREFIX }
  from '../../../shared/remote-chat/projectComputer';
import { remoteAttachments } from '../../../shared/remote-chat/composerAttachments';
import { createCliGuiFixture } from '../e2e/cli-gui-fixture';
import { agentDirectory, projectConfiguration, projectPrompt } from './project';
import { timelineEntry } from './mapping';

const pc = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const cwd = projectKey(pc, 'F:\\projects\\样例');
const file = { kind: 'file' as const, name: 'index.ts', path: 'f:/projects/样例/src/index.ts' };
const reference = { ...file, path: projectKey(pc, file.path) };
const projectLaunch = { command: resolve('remoteai'), argument: '--remote-project-mcp=' + other };
const create = { action: 'create' as const, engine: 'claude' as const, model: 'test', cwd };

it('separates identical project paths and never resolves project paths on the agent OS', () => {
  for (const dir of ['D:/', 'C:\\work\\app', '/home/project', '/']) {
    const key = projectKey(pc, dir);
    expect(key).not.toBe(projectKey(other, dir));
    expect(projectLocation(key)).toEqual({ deviceId: pc, cwd: dir });
    expect(agentDirectory(key)).toBeUndefined();
    expect(agentDirectory(dir)).toBe(dir);
  }
  for (const path of ['relative', 'C:name', '\\\\host\\share', '/work/../secret', '/root\nfile', '/a/./b']) {
    expect(() => projectKey(pc, path)).toThrow();
  }
  expect(() => agentDirectory(PROJECT_PREFIX + 'invalid')).toThrow();
  expect(() => projectKey('not-a-pc', '/work')).toThrow();
});

it('uses a private helper only for bound sessions, retaining permission checks', () => {
  expect(projectConfiguration({ ...create, cwd: resolve('project') })).toEqual({});
  expect(() => projectConfiguration(create)).toThrow();
  const gemini = projectConfiguration({ ...create, projectLaunch, engine: 'gemini' });
  expect(gemini.options).toEqual({ supportsMcpServers: true,
    clientCapabilities: { terminal: false, fs: { readTextFile: false, writeTextFile: false } } });
  expect(gemini.mcpServers).toEqual(projectConfiguration({ ...create, projectLaunch }).mcpServers);
  expect(() => projectConfiguration({ ...create, engine: 'gemini' })).toThrow();
  expect(() => projectConfiguration({ ...create, engine: 'gemini', projectLaunch,
    phone: { deviceId: 'one', name: 'Phone' } })).toThrow();
  expect(() => projectConfiguration({ ...create, projectLaunch, phone: { deviceId: 'one', name: 'Phone' } })).toThrow();
  expect(() => projectConfiguration({ ...create, projectLaunch: { ...projectLaunch, argument: '--other' } })).toThrow();
  const project = projectConfiguration({ ...create, projectLaunch });
  expect(project.mcpServers).toEqual({ remoteai_project: {
    type: 'stdio', command: projectLaunch.command, args: [projectLaunch.argument], alwaysLoad: true,
  } });
  expect(project.options).toMatchObject({ extraArgs: { 'strict-mcp-config': null, tools: '' },
    disallowedTools: expect.arrayContaining(['Read', 'Write', 'Edit', 'Bash', 'PowerShell']) });
  expect(project.options).not.toHaveProperty('allowedTools');
  expect(project).not.toHaveProperty('modeId');
  expect(JSON.stringify(project)).not.toContain(pc);
});

it('only accepts file and folder references inside the bound checkout and uses project-relative paths', () => {
  const root = projectLocation(cwd)!;
  expect(projectRelative(root, reference.path)).toBe('src/index.ts');
  expect(projectRelative(projectLocation(projectKey(pc, '/'))!, projectKey(pc, '/home/file'))).toBe('home/file');
  expect(() => projectRelative(projectLocation(projectKey(pc, '/Repo'))!, projectKey(pc, '/repo/file'))).toThrow();
  expect(() => remoteAttachments([reference], 'relay')).toThrow();
  expect(remoteAttachments([reference], 'relay', true)).toEqual([reference]);
  const text = projectPrompt(cwd, 'Review', [reference]);
  expect(text).toContain('src/index.ts');
  expect(text).not.toContain(pc);
  expect(text).not.toContain('@');
  expect(() => projectPrompt(undefined, 'Review', [reference])).toThrow();
  for (const path of [file.path, projectKey(pc, 'F:/projects/样例2/index.ts'), projectKey(other, file.path),
    projectKey(pc, '/etc/index.ts'), projectKey(pc, 'D:/projects/样例/src/index.ts')]) {
    expect(() => projectPrompt(cwd, 'Review', [{ ...file, path }])).toThrow();
  }
});

it('only renders confirmed project changes and never turns a rejected tool into a successful edit', () => {
  const input = { path: 'src/main.ts', oldText: 'foo', text: 'bar' };
  const item = { type: 'tool_call' as const, status: 'completed' as const, error: null, callId: 'a',
    name: 'mcp__remoteai_project__project_edit', detail: { type: 'unknown' as const,
      input, output: { output: { path: input.path, revision: 'new' } } } };
  expect(timelineEntry(item, 1, 2).changes).toEqual([{ path: 'src/main.ts', kind: { type: 'update' },
    diff: '@@ @@\n-foo\n+bar' }]);
  expect(timelineEntry({ ...item, status: 'failed', error: 'stale' }, 1, 2).changes).toBeUndefined();
  expect(timelineEntry({ ...item, status: 'running' }, 1, 2).changes).toBeUndefined();
  expect(timelineEntry({ ...item, name: 'another_project_edit' }, 1, 2).changes).toBeUndefined();
  expect(timelineEntry({ ...item, detail: { ...item.detail, output: { error: 'conflict' } } }, 1, 2)
    .changes).toBeUndefined();
});

it.each(['claude', 'gemini'] as const)('keeps a read-only %s plan when choosing another computer', async engine => {
  const fixture = createCliGuiFixture();
  const controller = new CliController(fixture.transport);
  await controller.refresh();
  controller.chooseEngine(engine);
  controller.newConversation(cwd);
  await controller.loadCatalog();
  expect(controller.getSnapshot()).toMatchObject({ engine, cwd });
  const second = projectKey(other, projectLocation(cwd)!.cwd);
  controller.patch({ mode: engine === 'gemini' ? 'yolo' : 'bypassPermissions' });
  controller.followCodex(undefined, second, false);
  await controller.loadCatalog();
  expect(controller.getSnapshot().mode).toBe('default');
  controller.patch({ mode: 'plan' });
  controller.followCodex(undefined, cwd, false);
  await controller.loadCatalog();
  expect(controller.getSnapshot().mode).toBe('plan');
  const draft = { text: 'Inspect only', access: 'read-only' as const };
  expect(await controller.submit(draft, { create: vi.fn(), send: vi.fn() })).toBe(true);
  expect(fixture.calls.find(entry => entry.action === 'create'))
    .toMatchObject({ engine, cwd, mode: 'plan' });
});

it.each(['claude', 'gemini'] as const)('keeps %s, project and attachments on their respective PCs', async engine => {
  const fixture = createCliGuiFixture();
  const controller = new CliController(fixture.transport);
  await controller.refresh();
  controller.chooseEngine(engine);
  controller.followCodex(undefined, cwd, false);
  await vi.waitFor(() => expect(controller.getSnapshot().catalog?.status).toBe('ready'));
  const host = { create: vi.fn(), send: vi.fn() };
  const draft = { text: 'Review', access: 'workspace-write' as const, attachments: [file] };
  expect(await controller.submit({ ...draft, skills: [{ name: 'agent', path: file.path }] }, host)).toBe(false);
  expect(fixture.calls.some(entry => entry.action === 'create')).toBe(false);
  expect(await controller.submit(draft, host)).toBe(true);
  expect(fixture.calls.find(entry => entry.action === 'create'))
    .toMatchObject({ engine, cwd, model: 'gpt-6' });
  expect(fixture.calls.find(entry => entry.action === 'send'))
    .toMatchObject({ engine, attachments: [reference] });
  expect(controller.getSnapshot().origin?.cwd).toBe(cwd);
  controller.chooseEngine('codex');
  expect(controller.getSnapshot().engine).toBe(engine);
  controller.chooseEngine(engine === 'gemini' ? 'claude' : 'gemini');
  expect(controller.getSnapshot().engine).toBe(engine);
  expect(host.send).not.toHaveBeenCalled();
  expect(host.create).not.toHaveBeenCalled();
});
