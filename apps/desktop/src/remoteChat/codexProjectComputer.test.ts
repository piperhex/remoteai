// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { testModels } from '../../../../shared/conversation/testing/models';
import { basicChatHandshake } from '../../../../shared/remote-chat/testing/handshake';
import { pagedHistoryDelta } from '../../../../shared/remote-chat/testing/history';
import { ChatController } from '../../../../shared/remote-chat/client/controller';
import { canMoveThreadToProject, canSelectProject } from '../../../../shared/remote-chat/projects';
import { projectKey, projectMessage } from '../../../../shared/remote-chat/projectComputer';
import { remoteAttachments } from '../../../../shared/remote-chat/composerAttachments';
import { CliController } from '../../../../shared/cli-gui/controller';
import { createCliGuiFixture } from '../../e2e/cli-gui-fixture';

const device = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const checkout = 'F:/projects/site';
const cwd = projectKey(device, checkout);
const windows = { id: 'agent-chat', cwd, updatedAt: 1, preview: '', turns: [] };
const file = { kind: 'file' as const, path: checkout + '/README.md', name: 'README.md' };
const message = { access: 'workspace-write' as const, text: 'review', attachments: [file] };
const reference = { ...file, path: cwd + '/README.md' };
let controller: ChatController;

async function setup(capability = true, gemini = false) {
  localStorage.clear();
  const request = vi.fn(async (method, body) => {
    if (method === 'connect') return { ...basicChatHandshake, agentProjectsV1: true,
      codexProjectsV1: capability, ...(gemini && { geminiProjectsV1: true }) };
    if (body.operation === 'models') return { data: testModels };
    if (body.operation === 'queueRead') return { revision: 0, threads: {} };
    if (body.operation === 'syncHistory') return pagedHistoryDelta(windows, body.known, body.window);
    if (body.operation === 'start') return { thread: { ...windows, cwd: checkout } };
    if (body.operation === 'queueEnqueue') return { revision: 1, threads: {} };
    return { data: [], nextCursor: null };
  });
  controller = new ChatController(events => ({
    start: () => { events.mode('relay'); events.ready(); }, stop() {},
    request: <T,>(method: string, body?: unknown) => request(method, body) as Promise<T>,
  }));
  controller.start();
  await vi.waitFor(() => expect(controller.snapshot().ready).toBe(true));
  return request;
}

afterEach(() => controller?.stop());

it('does not start a Codex thread on an older agent that only supports Claude projects', async () => {
  const requests = await setup(false);
  controller.chooseDraftProject({ cwd, label: 'site' });
  expect(await controller.enqueueMessage(message)).toBe(false);
  expect(requests.mock.calls.some(([, body]) => ['start', 'send'].includes(body.operation))).toBe(false);
});

it('checks the computer on new threads even if both checkouts have the same path', async () => {
  const requests = await setup();
  controller.chooseDraftProject({ cwd, label: 'site' });
  expect(await controller.send(message)).toBe(false);
  expect(requests.mock.calls.some(([, body]) => body.operation === 'start' && body.cwd === cwd)).toBe(true);
  expect(requests.mock.calls.some(([, body]) => body.operation === 'send')).toBe(false);
});

it('keeps the project fixed and qualifies queued references before sending them to the agent', async () => {
  const requests = await setup();
  await controller.select(windows);
  expect(canMoveThreadToProject(controller.snapshot(), windows.id)).toBe(false);
  expect(canSelectProject(controller.snapshot())).toBe(false);
  expect(await controller.enqueueMessage(message)).toBe(true);
  await vi.waitFor(() => expect(requests).toHaveBeenCalledWith('request', expect.objectContaining({
    operation: 'queueEnqueue', threadId: windows.id, attachments: [reference],
  })));
});

it('never accepts foreign device references, uploads, agent skills or directory escapes', () => {
  expect(projectMessage(message, checkout)).toBe(message);
  expect(projectMessage(message, cwd).attachments).toEqual([reference]);
  expect(remoteAttachments([reference], 'relay', true)).toEqual([reference]);
  for (const path of [projectKey(other, file.path), 'F:/projects/other/README.md', 'F:/projects/site/../x']) {
    expect(() => projectMessage({ ...message, attachments: [{ ...file, path }] }, cwd)).toThrow();
  }
  expect(() => projectMessage({ ...message, attachments: [{ ...file, path: '', data: 'YWJj' }] }, cwd)).toThrow();
  expect(() => projectMessage({ ...message, skills: [{ name: 'skill', path: 'D:/SKILL.md' }] }, cwd)).toThrow();
});

it('blocks project drafts on an older agent even when Claude and Codex are supported', async () => {
  await setup();
  const fixture = createCliGuiFixture();
  const cli = new CliController({ ...fixture.transport,
    supportsGeminiProjects: controller.cliGui.supportsGeminiProjects });
  await cli.refresh();
  cli.newConversation(cwd);
  cli.chooseEngine('gemini');
  expect(cli.getSnapshot()).toMatchObject({ engine: 'codex', error: 'client.cliGui.projectUnsupported' });
  cli.newConversation(checkout);
  cli.chooseEngine('gemini');
  cli.followCodex(undefined, cwd, false);
  expect(await cli.submit(message, { create: vi.fn(), send: vi.fn() })).toBe(false);
  expect(fixture.calls.some(request => request.action === 'create' || request.action === 'send')).toBe(false);
});

it('offers all three engines before sending and locks the engine afterwards', async () => {
  await setup(true, true);
  expect(controller.cliGui.supportsGeminiProjects?.()).toBe(true);
  const fixture = createCliGuiFixture();
  const cli = new CliController(fixture.transport);
  await cli.refresh();
  cli.newConversation(cwd);
  expect(cli.getSnapshot().engine).toBe('codex');
  cli.chooseEngine('claude');
  expect(cli.getSnapshot().engine).toBe('claude');
  cli.chooseEngine('codex');
  expect(cli.getSnapshot().engine).toBe('codex');
  cli.chooseEngine('gemini');
  expect(cli.getSnapshot().engine).toBe('gemini');
  cli.followCodex(windows.id, cwd, false);
  cli.chooseEngine('gemini');
  expect(cli.getSnapshot().engine).toBe('codex');
  cli.chooseEngine('claude');
  expect(cli.getSnapshot().engine).toBe('codex');
  expect(fixture.calls.some(request => request.action === 'create')).toBe(false);
});
