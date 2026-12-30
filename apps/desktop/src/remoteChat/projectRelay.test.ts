import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ConnectionEvents } from '../../../../shared/remote-chat/client/connection';
import { ProjectClients } from '../../../../shared/remote-chat/client/projectClients';
import { projectDocuments } from '../../../../shared/remote-chat/client/projectDocuments';
import { createGuiToolsClient } from '../../../../shared/remote-chat/guiTools';
import { projectKey, PROJECT_UNAVAILABLE } from '../../../../shared/remote-chat/projectComputer';
import { projectOperation, receiveProjectOperation } from './projectRelay';
import { desktopProjectRelay } from './desktopProjectRelay';
import { isAgentCommand } from './agentCommandProtocol';

const bridge = vi.hoisted(() => ({ dial: vi.fn(), invoke: vi.fn() }));
vi.mock('../api/backend', () => ({ invoke: bridge.invoke }));
vi.mock('../pages/codexGui/remote/desktopChatConnection', () => ({ desktopChatConnection: bridge.dial }));

const account = { userId: 'owner', baseUrl: 'https://server.invalid' };
const pc = '00000000-0000-4000-8000-000000000001';
const other = '00000000-0000-4000-8000-000000000002';
const cwd = 'F:/projects/storefront';
const input = { operation: 'guiTerminalOpen', cwd };
const forward = { deviceId: pc, operation: 'agentProjectForward', input };

function setup(capability = true) {
  const relay = desktopProjectRelay();
  const stop = vi.fn();
  const request = vi.fn(async (method: string, _body: unknown): Promise<unknown> =>
    method === 'connect' ? { conversationToolsV1: true, agentProjectsV1: capability } : 'Windows');
  bridge.dial.mockImplementation((_user, _pc, events: ConnectionEvents) =>
    ({ start: () => events.ready(), stop, request }));
  return { relay, request, stop };
}
beforeEach(() => {
  vi.resetAllMocks();
  bridge.invoke.mockResolvedValue(account);
});
afterEach(() => vi.useRealTimers());

it('binds editors, Git, terminal and file references to one device and keeps agent settings separate', async () => {
  const local = vi.fn(async (_input: object): Promise<never> => { throw new Error('Agent fallback'); });
  const send = vi.fn(async (_input: object) => null);
  const vm = createGuiToolsClient(local);
  let ready = true;
  const clients = new ProjectClients(vm, <T,>(body: object) => send(body) as Promise<T>, () => ready);
  const project = clients.forWorkspace(projectKey(pc, cwd));
  expect(project.cwd).toBe(cwd);
  expect(project.tools).toBe(clients.forWorkspace(projectKey(pc, cwd)).tools);
  expect(project.tools).not.toBe(clients.forWorkspace(projectKey(other, cwd)).tools);
  expect(project.tools.settings).toBe(vm.settings);
  expect(project.tools.git.savedReview).toBe(vm.git.savedReview);
  expect(clients.forWorkspace(cwd).tools).toBe(vm);
  await project.tools.git.changes(cwd);
  await project.tools.terminal.open(cwd, { cols: 80, rows: 24 });
  await project.tools.terminal.write('terminal', 'pwd');
  await clients.forDevice(pc).directories(cwd, true);
  await clients.forDevice(pc).files({ cwd, threadId: 'vm-chat', query: 'note' });
  expect(send.mock.calls.map(([body]) => body)).toEqual([
    { operation: 'agentProjectForward', deviceId: pc, input: { operation: 'guiGitChanges', cwd } },
    { ...forward, input: { ...input, size: { cols: 80, rows: 24 } } },
    { ...forward, input: { operation: 'guiTerminalWrite', id: 'terminal', data: 'pwd' } },
    { ...forward, input: { operation: 'projectDirectories', directory: cwd, includeFiles: true } },
    { ...forward, input: { operation: 'projectFiles', cwd, query: 'note' } },
  ]);
  expect(send.mock.calls.map(([body]) => isAgentCommand('request', body))).toEqual([false, true, true, false, false]);
  ready = false;
  await expect(project.tools.terminal.write('one', 'echo')).rejects.toThrow(PROJECT_UNAVAILABLE);
  ready = true;
  await expect(clients.forWorkspace('remoteai-project://bad').tools.git.changes(cwd))
    .rejects.toThrow(PROJECT_UNAVAILABLE);
  expect(send).toHaveBeenCalledTimes(5);
  expect(local).not.toHaveBeenCalled();
});

it('browses another drive on the project computer without changing the selected project', async () => {
  const agent = createGuiToolsClient(async () => { throw new Error('Wrong device'); });
  const send = vi.fn(async (_body: object) => null);
  const clients = new ProjectClients(agent, <T,>(body: object) => send(body) as Promise<T>, () => true);
  const project = clients.forWorkspace(projectKey(pc, cwd));
  const browser = project.tools.projectBrowser;
  await browser.directories?.('');
  await browser.directories?.('C:/Users', true);
  await browser.list('C:/Users', '');
  expect(send.mock.calls.map(([body]) => body)).toEqual([
    { ...forward, input: { operation: 'projectDirectories', directory: '', includeFiles: false } },
    { ...forward, input: { operation: 'projectDirectories', directory: 'C:/Users', includeFiles: true } },
    { ...forward, input: { operation: 'projectFiles', cwd: 'C:/Users', directory: '' } },
  ]);
  expect(project.cwd).toBe(cwd);
});

it('resolves file links against the selected checkout even if the agent or another PC has the same path', async () => {
  const agent = createGuiToolsClient(async () => { throw new Error('Wrong device'); });
  const send = vi.fn(async (_body: object) => ({ path: cwd + '/readme.md', kind: 'text', text: 'Windows', size: 7 }));
  const clients = new ProjectClients(agent, <T,>(body: object) => send(body) as Promise<T>, () => true);
  const key = projectKey(pc, cwd);
  const access = projectDocuments(key, clients.forWorkspace(key).tools);
  const file = { path: 'readme.md', threadId: 'vm-only' };
  await access.files.perform(file, { type: 'metadata' });
  expect(send).toHaveBeenCalledWith({ ...forward, input: { operation: 'guiFileAction',
    target: { path: cwd + '/readme.md', threadId: null }, action: { type: 'metadata' } } });
  expect(await access.load('vm-only', './readme.md')).toMatchObject({ text: 'Windows' });
  expect(send).toHaveBeenLastCalledWith({ ...forward, input: {
    operation: 'projectFileRead', cwd, path: cwd + '/readme.md', window: { open: true, token: expect.any(String) } } });
  expect(access.path(projectKey(pc, cwd + '/readme.md'))).toBe(cwd + '/readme.md');
  for (const path of ['../secret', 'C:/readme.md', projectKey(other, cwd + '/readme.md'), '/other']) {
    await expect(access.files.open({ path, threadId: null })).rejects.toThrow();
  }
  expect(send).toHaveBeenCalledTimes(2);
});

it('routes project checks to Windows and never restores against a different thread database', async () => {
  const vm = createGuiToolsClient(async () => { throw new Error('VM checkout'); });
  const send = vi.fn(async (_body: object) => null);
  const clients = new ProjectClients(vm, <T,>(body: object) => send(body) as Promise<T>, () => true);
  const project = clients.forWorkspace(projectKey(pc, cwd));
  await project.tools.review.snapshot(project.cwd);
  await project.tools.review.run(project.cwd, 'test', 'revision');
  expect(send).toHaveBeenNthCalledWith(1,
    { ...forward, input: { operation: 'guiTaskReview', action: 'snapshot', cwd } });
  const action = { ...forward, input: { operation: 'guiTaskReview', action: 'run', cwd,
    check: 'test', revision: 'revision' } };
  expect(send).toHaveBeenNthCalledWith(2, action);
  expect(isAgentCommand('request', action)).toBe(true);
  expect(() => projectOperation({ ...forward, input: { operation: 'guiTaskRestore' } })).toThrow();
});

it('uses one authenticated connection per viewer and computer and tears idle connections down', async () => {
  vi.useFakeTimers();
  const { relay, request, stop } = setup();
  await expect(Promise.all([relay.forward('a', forward), relay.forward('a', forward)]))
    .resolves.toEqual(['Windows', 'Windows']);
  expect(bridge.dial).toHaveBeenCalledExactlyOnceWith(account, pc, expect.anything(), 'tools');
  expect(request).toHaveBeenLastCalledWith('request',
    { operation: 'agentProjectUi', identity: account, deviceId: pc, input });
  await relay.forward('b', forward);
  await relay.forward('a', { ...forward, deviceId: other });
  expect(bridge.dial).toHaveBeenCalledTimes(3);
  relay.release('a');
  expect(stop).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(90_000);
  expect(stop).toHaveBeenCalledTimes(3);
});

it('does not dispatch to old hosts, disconnected sessions, or operators who signed out', async () => {
  const { relay, request, stop } = setup(false);
  await expect(relay.forward('gui', forward)).rejects.toThrow('client.localAgent.upgrade');
  expect(request).toHaveBeenCalledTimes(1);
  expect(stop).toHaveBeenCalledOnce();
  const stale = relay.forward('gui', forward);
  relay.release('gui');
  await expect(stale).rejects.toThrow(PROJECT_UNAVAILABLE);
  bridge.invoke.mockRejectedValueOnce(new Error(PROJECT_UNAVAILABLE));
  await expect(relay.forward('gui', forward)).rejects.toThrow(PROJECT_UNAVAILABLE);
  expect(bridge.dial).toHaveBeenCalledTimes(1);
});

it('leases a project watch through the target identity and forwards only response events', async () => {
  vi.useFakeTimers();
  const { relay, request, stop } = setup();
  request.mockResolvedValueOnce({ conversationToolsV1: true, agentProjectsV1: true, guiToolWatchV1: true })
    .mockResolvedValueOnce({ watching: true });
  const input = { operation: 'guiTerminalRead', id: 'shell', cursor: 4 };
  const receive = vi.fn(), unavailable = vi.fn();
  const close = relay.watchTool('viewer', { ...forward, input }, receive, unavailable);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(request).toHaveBeenCalledTimes(2);
  expect(stop).not.toHaveBeenCalled();
  const registration = request.mock.calls[1][1] as { watchId: string };
  expect(registration).toEqual({ operation: 'guiToolWatch', watchId: expect.any(String),
    input: { operation: 'agentProjectUi', deviceId: pc, identity: account, input } });
  const events = bridge.dial.mock.calls[0][2] as ConnectionEvents;
  const data = { found: true, cursor: 5, events: [{ type: 'output' }] };
  const event = { method: 'guiTool/updated', params: { watchId: registration.watchId, data } };
  events.event(event);
  close();
  events.event(event);
  expect(receive).toHaveBeenCalledExactlyOnceWith(data);
  expect(unavailable).not.toHaveBeenCalled();
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiToolUnwatch', watchId: registration.watchId });
  await vi.advanceTimersByTimeAsync(90_000);
  expect(stop).toHaveBeenCalledOnce();
});

it('never registers project writes and never replays a request to an old host', async () => {
  vi.useFakeTimers();
  const { relay, request } = setup();
  const receive = vi.fn(), unavailable = vi.fn();
  expect(() => relay.watchTool('viewer', forward, receive, unavailable)).toThrow(PROJECT_UNAVAILABLE);
  expect(() => relay.watchTool('viewer', { ...forward, input: { operation: 'guiTerminalWrite', data: 'bad' } },
    receive, unavailable)).toThrow(PROJECT_UNAVAILABLE);
  const close = relay.watchTool('viewer', { ...forward, input: { operation: 'guiTerminalList', cwd } },
    receive, unavailable);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(request).toHaveBeenCalledOnce();
  expect(request.mock.calls[0][0]).toBe('connect');
  expect(unavailable).toHaveBeenCalledExactlyOnceWith('legacy');
  expect(receive).not.toHaveBeenCalled();
  close();
});

it('forwards archive progress through the original project link and keeps it leased until release', async () => {
  vi.useFakeTimers();
  const { relay, request, stop } = setup();
  const subscribed = { ...forward, input: { operation: 'guiArchiveProgress', transferId: pc, preparationId: other } };
  const receive = vi.fn();
  const unavailable = vi.fn();
  const rejected = relay.watchArchive('unknown', subscribed, receive, unavailable);
  await vi.advanceTimersByTimeAsync(0);
  expect(unavailable).toHaveBeenCalledOnce();
  expect(bridge.dial).not.toHaveBeenCalled();
  rejected();
  await relay.forward('viewer', { ...forward, input: { operation: 'downloadOpen', transferId: pc } });
  request.mockResolvedValueOnce({ watching: true });
  const close = relay.watchArchive('viewer', subscribed, receive, unavailable);
  await vi.advanceTimersByTimeAsync(180_000);
  expect(stop).not.toHaveBeenCalled();
  const registration = request.mock.calls.at(-1)![1] as { watchId: string };
  expect(registration).toMatchObject({ operation: 'guiToolWatch', input: subscribed.input });
  const events = bridge.dial.mock.calls[0][2] as ConnectionEvents;
  const data = { preparationId: other, finished: false };
  events.event({ method: 'guiTool/updated', params: { watchId: registration.watchId, data } });
  expect(receive).toHaveBeenCalledWith(data);
  close();
  expect(request).toHaveBeenLastCalledWith('request',
    { operation: 'guiToolUnwatch', watchId: registration.watchId });
  await vi.advanceTimersByTimeAsync(90_000);
  expect(stop).toHaveBeenCalledOnce();
});

it('rejects wrong origins, recursive forwarding and operations outside of project tools', async () => {
  for (const operation of ['agentProjectForward', 'agentProjectUi', 'agentProjectTool', 'guiAccountSelect',
    'guiTerminalSshProfiles', 'send', 'cliGui', 'guiBrowser', 'guiProjectSelect', 'agentCommandStage',
    'guiGitUnregistered', 'guiTaskRestore', 'savedTurnReview']) {
    expect(() => projectOperation({ ...forward, input: { operation } })).toThrow();
  }
  expect(() => projectOperation({ ...forward, deviceId: 'not-a-computer' })).toThrow();
  for (const identity of [{ ...account, userId: 'stranger' }, { ...account, baseUrl: 'https://other.invalid' }]) {
    await expect(receiveProjectOperation({ ...forward, identity })).rejects.toThrow(PROJECT_UNAVAILABLE);
  }
  await expect(receiveProjectOperation({ ...forward, identity: account })).resolves.toEqual(input);
  expect(bridge.invoke).toHaveBeenLastCalledWith('agent_project_identity', { expected: pc });
});

it('drops a failed project link before the next request, even if no offline notification arrives', async () => {
  const { relay, stop } = setup();
  await relay.forward('one', forward);
  const events = bridge.dial.mock.calls[0][2] as ConnectionEvents;
  events.error('Transport closed');
  await Promise.resolve();
  expect(stop).toHaveBeenCalledOnce();
  await relay.forward('one', forward);
  expect(bridge.dial).toHaveBeenCalledTimes(2);
  relay.release();
});

it('never replays a write after a lost receipt or delivers an old callback to the new device', async () => {
  const { relay, request } = setup();
  request.mockResolvedValueOnce({ conversationToolsV1: true, agentProjectsV1: true })
    .mockRejectedValueOnce(new Error('client.cliGui.projectInterrupted'));
  await expect(relay.forward('tab', forward)).rejects.toThrow('client.cliGui.projectInterrupted');
  expect(request).toHaveBeenCalledTimes(2);
  const events = bridge.dial.mock.calls[0][2] as ConnectionEvents;
  events.mode('offline');
  await Promise.resolve();
  await relay.forward('tab', { ...forward, deviceId: other });
  expect(bridge.dial).toHaveBeenCalledTimes(2);
  expect(request).toHaveBeenCalledTimes(4);
  expect(request).toHaveBeenLastCalledWith('request', expect.objectContaining({ deviceId: other }));
  relay.release();
});
