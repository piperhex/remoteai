// @vitest-environment jsdom
import { act, useSyncExternalStore } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ChatController } from '../../../../../../shared/remote-chat/client/controller';
import type { ChatConnection } from '../../../../../../shared/remote-chat/client/connection';
import type { GitRequest, GitStatus } from '../../../../../../shared/remote-chat/gitWorkspace';
import { RemoteGuiProject } from '../../../../../../shared/conversation/remote/RemoteGuiProject';
import { ProjectComputerPicker } from '../../../../../../shared/conversation/remote/ProjectComputerPicker';
import type { GuiComputerNavigation } from '../../../../../../shared/conversation/remote/types';
import { gitApi } from '../../../../../../shared/conversation/gitApi';
import { withGuiToolWatch } from '../../../../../../shared/remote-chat/toolUpdates';
import { ToolFeed } from '../../../remoteChat/toolFeed.fixture';
import { saveProject } from '../../../../../../shared/conversation/projectCatalog';

vi.mock('../../../../../../shared/conversation/gitApi', () => ({ gitApi: { request: vi.fn() } }));
vi.mock('../../../../../../shared/conversation/GuiHostPicker', () => ({ GuiHostPicker: () => <span>测试电脑</span> }));
const navigation: GuiComputerNavigation = { current: null, devices: [], authenticated: true,
  loading: false, error: '', refresh() {}, choose() {}, login() {} };
const remoteTopic = { name: 'origin/topic', reference: 'refs/remotes/origin/topic',
  localBranch: 'topic', create: true, occupied: false };
const original: GitStatus = { cwd: '/remote/project', branch: 'develop', isWorktree: false, changedFiles: 1,
  branches: [{ name: 'develop', occupied: false }, { name: 'feature', occupied: false },
    { name: 'occupied', occupied: true }] };
let root: Root;
let container: HTMLDivElement;
let controller: ChatController;
let status: GitStatus;
const request = vi.fn<ChatConnection['request']>();

function Harness({ active = true, computers = navigation }: { active?: boolean; computers?: GuiComputerNavigation }) {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return <RemoteGuiProject state={state} controller={controller} computers={computers} active={active} />;
}
const render = (active = true) => act(async () => root.render(<Harness active={active} />));
const button = (label: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button'))
  .find(element => element.getAttribute('aria-label') === label || element.textContent === label)!;
const click = (label: string) => act(async () => button(label).click());
async function branchName(name: string) {
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="新分支名称"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addListener() {}, removeListener() {} }));
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => computedStyle(element));
  status = original;
  localStorage.clear();
  request.mockReset().mockImplementation(async (_method, body) => {
    const fields = body as { operation: string; cwd: string; directory: string };
    if (fields.operation === 'guiProjects') return [{ cwd: '/remote/app', label: '远程应用' }];
    if (fields.operation === 'guiProjectSelect') return { cwd: fields.cwd, label: 'app' };
    if (fields.operation === 'projectDirectories') return {
      directory: fields.directory, parent: '/remote', entries: [{ name: 'child', path: '/remote/project/child' }],
    };
    const input = (body as { request: GitRequest }).request;
    if (input.operation === 'switch') status = { ...status, branch: input.branch };
    if (input.operation === 'status' && input.includeRemoteBranches) {
      return { ...status, remoteBranches: [remoteTopic] };
    }
    if (input.operation === 'switchRemote') status = { ...status, branch: input.localBranch };
    if (input.operation === 'createWorktree') {
      status = { ...status, branch: input.branch, cwd: '/remote/worktrees/new', isWorktree: true };
    }
    return status;
  });
  controller = new ChatController(() => ({ start() {}, stop() {},
    request: <T,>(...args: Parameters<ChatConnection['request']>) => request(...args) as Promise<T>,
  }));
  Object.assign(controller.snapshot(), { ready: true, draftProject: { cwd: status.cwd, label: '项目' } });
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  controller.stop(); container.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.clearAllMocks();
});

it('shows the same workspace controls, loads remote branches and switches without invoking local Git', async () => {
  await render();
  expect(button('工作位置').textContent).toContain('远程电脑');
  expect(button('切换 Git 分支').textContent).toContain('develop');
  await click('切换 Git 分支');
  const occupied = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
    .find(element => element.textContent?.includes('occupied'))!;
  expect(occupied.disabled).toBe(true);
  await click('feature');
  expect(button('切换 Git 分支').textContent).toContain('feature');
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiGitWorkspace', request: {
    operation: 'switch', cwd: original.cwd, branch: 'feature', create: false,
  } });
  expect(gitApi.request).not.toHaveBeenCalled();
});

it('creates a remote worktree and uses its directory for the next conversation', async () => {
  await render(); await click('工作位置'); await click('新建远程工作树');
  await branchName('parallel');
  await click('创建工作树');
  expect(controller.snapshot().draftProject?.cwd).toBe('/remote/worktrees/new');
  expect(button('工作位置').textContent).toContain('远程工作树');
  expect(button('切换 Git 分支').textContent).toContain('parallel');
  expect(controller.snapshot().workspaceBusy).toBe(false);
});

it('creates a branch in the selected remote project', async () => {
  await render(); await click('切换 Git 分支'); await click('创建并切换新分支…');
  await branchName('feature/new'); await click('创建并切换');
  expect(button('切换 Git 分支').textContent).toContain('feature/new');
  expect(controller.snapshot().draftProject?.cwd).toBe(original.cwd);
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiGitWorkspace', request: {
    operation: 'switch', cwd: original.cwd, branch: 'feature/new', create: true,
  } });
});

it('keeps a completed remote worktree when the connection is still synchronizing', async () => {
  await render(); await click('工作位置'); await click('新建远程工作树'); await branchName('parallel');
  let finish!: (value: GitStatus) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await click('创建工作树');
  Object.assign(controller.snapshot(), { ready: false });
  await render();
  await act(async () => finish({ ...original, cwd: '/remote/worktrees/new', isWorktree: true }));
  expect(controller.snapshot().draftProject?.cwd).toBe('/remote/worktrees/new');
  expect(controller.snapshot().workspaceBusy).toBe(false);
});

it('blocks sending during a checkout and leaves the original project selected after failure', async () => {
  await render(); await click('切换 Git 分支');
  let fail!: (error: Error) => void;
  request.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  await click('feature');
  expect(controller.snapshot().workspaceBusy).toBe(true);
  expect(button('选择远程项目').disabled).toBe(true);
  const calls = request.mock.calls.length;
  expect(await controller.send({ text: 'test', access: 'workspace-write' })).toBe(false);
  expect(await controller.goals.start({ text: 'test goal', access: 'workspace-write' })).toBe(false);
  expect(request).toHaveBeenCalledTimes(calls);
  await act(async () => fail(new Error('请检查未提交的修改。')));
  expect(controller.snapshot().draftProject?.cwd).toBe(original.cwd);
  expect(button('切换 Git 分支').textContent).toContain('develop');
  expect(controller.snapshot().workspaceBusy).toBe(false);
  expect(document.body.textContent).toContain('请检查未提交的修改。');
});

it('lets an idle conversation switch local branches on a connected host that omits remote refs', async () => {
  const feed = new ToolFeed();
  withGuiToolWatch(controller.guiTools.workspace, feed.watch);
  Object.assign(controller.snapshot(), { ready: false });
  await render(); expect(request).not.toHaveBeenCalled();
  expect(button('切换 Git 分支').disabled).toBe(true);
  Object.assign(controller.snapshot(), { ready: true });
  await render(false); expect(request).not.toHaveBeenCalled();
  await render(); expect(request).toHaveBeenCalledOnce();
  Object.assign(controller.snapshot(), { selected: { id: 'existing', cwd: original.cwd } });
  await render();
  await act(async () => feed.push('guiGitWorkspace', original));
  expect(button('工作位置')).toBeUndefined();
  expect(button('切换 Git 分支').disabled).toBe(false);
  request.mockResolvedValueOnce(original);
  await click('切换 Git 分支');
  expect(button('获取 Fetch')).toBeUndefined();
  expect(document.body.textContent).not.toContain('远程分支');
  await click('feature');
  expect(button('切换 Git 分支').textContent).toBe('feature');
  expect(controller.snapshot().selected).toMatchObject({ id: 'existing', cwd: original.cwd });
});

it('keeps a local branch named like a remote ref distinct when fetching the first remote branches', async () => {
  const local = { name: remoteTopic.name, occupied: false };
  const repo = { ...original, branches: [...original.branches, local], remoteBranches: [] };
  await render();
  request.mockResolvedValueOnce(repo);
  await click('切换 Git 分支');
  expect(button('获取 Fetch').disabled).toBe(false);
  request.mockResolvedValueOnce({ ...repo, remoteBranches: [remoteTopic] });
  await click('获取 Fetch');
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiGitWorkspace', request: {
    operation: 'fetch', cwd: original.cwd,
  } });
  const matches = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
    .filter(element => element.textContent?.startsWith(remoteTopic.name));
  expect(matches).toHaveLength(2);
  await click(local.name);
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiGitWorkspace', request: {
    operation: 'switch', cwd: original.cwd, branch: local.name, create: false,
  } });
});

it('switches a remote ref from an idle chat and retains the selection across lightweight updates', async () => {
  const feed = new ToolFeed();
  withGuiToolWatch(controller.guiTools.workspace, feed.watch);
  const other = { id: 'other', cwd: '/remote/elsewhere', status: { type: 'active' } };
  Object.assign(controller.snapshot(), { selected: { id: 'existing', cwd: original.cwd }, threads: [other] });
  await render();
  await act(async () => feed.push('guiGitWorkspace', original));
  await click('切换 Git 分支');
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiGitWorkspace', request: {
    operation: 'status', cwd: original.cwd, includeRemoteBranches: true,
  } });
  await act(async () => feed.push('guiGitWorkspace', { ...original, changedFiles: 3 }));
  const remote = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'))
    .find(element => element.textContent?.includes('origin/topic'))!;
  await act(async () => remote.click());
  expect(request).toHaveBeenLastCalledWith('request', { operation: 'guiGitWorkspace', request: {
    operation: 'switchRemote', cwd: original.cwd, reference: remoteTopic.reference, localBranch: 'topic',
  } });
  expect(button('切换 Git 分支').textContent).toBe('topic');
  expect(controller.snapshot().selected).toMatchObject({ id: 'existing', cwd: original.cwd });
  expect(controller.snapshot().workspaceBusy).toBe(false);
  expect(gitApi.request).not.toHaveBeenCalled();
});

it.each([true, false])('locks only the branch when a sibling starts while the menu is open (draft=%s)', async draft => {
  const feed = new ToolFeed();
  withGuiToolWatch(controller.guiTools.workspace, feed.watch);
  if (!draft) Object.assign(controller.snapshot(), { selected: { id: 'existing', cwd: original.cwd } });
  await render();
  await act(async () => feed.push('guiGitWorkspace', original));
  await click('切换 Git 分支');
  expect(button('切换 Git 分支').getAttribute('aria-expanded')).toBe('true');
  const sibling = { cwd: original.cwd, title: 'Sibling', projectName: 'Project', running: true };
  Object.assign(controller.snapshot().sidebar.threads, { sibling });
  await render();
  expect(button('切换 Git 分支').disabled).toBe(true);
  expect(button('切换 Git 分支').getAttribute('aria-expanded')).toBe('false');
  expect(button('选择远程项目').disabled).toBe(false);
  if (draft) expect(button('工作位置').disabled).toBe(false);
  sibling.running = false;
  await render();
  expect(button('切换 Git 分支').disabled).toBe(false);
  expect(button('切换 Git 分支').getAttribute('aria-expanded')).toBe('false');
  expect(request.mock.calls.every(([, body]) => (body as { request: GitRequest }).request.operation === 'status'))
    .toBe(true);
});

const projectKey = 'remoteai-project://00000000-0000-4000-8000-000000000001/F:/project';
const agent = { deviceId: 'agent', name: 'Office PC', platform: 'windows', online: true };

it.each(['denied', 'offline', 'removed', 'phone', 'failed'])(
  'does not browse an unauthorized project or fall back to the agent’s files when access is %s', async reason => {
    const computer = { ...agent, deviceId: '00000000-0000-4000-8000-000000000001', name: 'Project PC' };
    const load = vi.spyOn(controller, 'loadRemoteComputers');
    if (reason === 'failed') load.mockRejectedValue(new Error('unavailable'));
    else load.mockResolvedValue(reason === 'removed' ? [] : [{
      ...computer, platform: reason === 'phone' ? 'android' : computer.platform,
      online: reason !== 'offline', available: reason !== 'denied',
    }]);
    const connect = vi.spyOn(controller.projectClients, 'forDevice');
    const choose = vi.fn();
    await act(async () => root.render(<ProjectComputerPicker controller={controller} computer={computer}
      choose={choose} close={vi.fn()} />));
    expect(document.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    expect(connect).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(choose).not.toHaveBeenCalled();
  },
);

it('drops a previous cross-computer draft only for a direct click on the active, connected agent', async () => {
  const finishAgentRequest = vi.fn();
  const computers = { ...navigation, current: agent, finishAgentRequest,
    agentRequest: { agentId: agent.deviceId, project: null } };
  const draw = (active: boolean, current = agent) => act(async () =>
    root.render(<Harness active={active} computers={{ ...computers, current }} />));
  Object.assign(controller.snapshot(), { ready: false, draftProject: { cwd: projectKey, label: 'project' } });
  await draw(true);
  Object.assign(controller.snapshot(), { ready: true });
  await draw(false);
  await draw(true, { ...agent, deviceId: 'other' });
  expect(finishAgentRequest).not.toHaveBeenCalled();
  expect(controller.snapshot().draftProject?.cwd).toBe(projectKey);
  await draw(true);
  expect(controller.snapshot().draftProject).toBeNull();
  expect(finishAgentRequest).toHaveBeenCalled();
});

it('starts a fresh direct chat without changing the project of an existing cross-computer conversation', async () => {
  const selected = { id: 'fixed', cwd: projectKey };
  Object.assign(controller.snapshot(), { selected, threads: [selected], draftProject: null });
  const finishAgentRequest = vi.fn();
  await act(async () => root.render(<Harness computers={{ ...navigation, current: agent, finishAgentRequest,
    agentRequest: { agentId: agent.deviceId, project: null } }} />));
  expect(controller.snapshot().selected).toBeNull();
  expect(controller.snapshot().draftProject).toBeNull();
  expect(selected.cwd).toBe(projectKey);
  expect(request).not.toHaveBeenCalledWith('request', expect.objectContaining({ operation: 'guiProjectSelect' }));
  expect(finishAgentRequest).toHaveBeenCalled();
});

it('searches remote projects, ignores this computer’s saved names, and selects a folder', async () => {
  saveProject({ path: '/remote/project', name: '本机名称' });
  saveProject({ path: '/local/only', name: '仅在本机' });
  await render(); await click('选择远程项目');
  expect(document.body.textContent).toContain('远程应用');
  expect(document.body.textContent).not.toContain('本机名称');
  expect(document.body.textContent).not.toContain('仅在本机');
  await act(async () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label="搜索项目"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '应用');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(document.querySelectorAll('[role="menuitemradio"]')).toHaveLength(1);
  await click('远程应用');
  expect(controller.snapshot().draftProject?.cwd).toBe('/remote/app');
  expect(request).toHaveBeenCalledWith('request', { operation: 'guiProjectSelect', cwd: '/remote/app' });
});

it('browses another remote folder for an idle existing conversation', async () => {
  Object.assign(controller.snapshot(), { selected: { id: 'existing', cwd: original.cwd, turns: [] } });
  await render(); expect(button('选择远程项目').disabled).toBe(false);
  await click('选择远程项目'); await click('新建项目'); await click('child');
  await click('使用此文件夹');
  expect(controller.snapshot().selected?.cwd).toBe('/remote/project/child');
  expect(request).toHaveBeenCalledWith('request', {
    operation: 'guiProjectSelect', cwd: '/remote/project/child', threadId: 'existing',
  });
});

it('shows a compact load error and retries when the menu is reopened', async () => {
  await render();
  request.mockRejectedValueOnce(new Error('offline'));
  await click('选择远程项目');
  expect(document.body.textContent).toContain('项目列表未能加载，请重新打开重试。');
  await click('选择远程项目'); await click('选择远程项目');
  expect(document.body.textContent).toContain('远程应用');
  expect(document.body.textContent).not.toContain('项目列表未能加载，请重新打开重试。');
});
