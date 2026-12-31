// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { invoke } from '../../../api/backend';
import { clearClientUpdates, publishClientUpdate } from '../../../../../../shared/realtime/topicStore';
import { useGuiComputers } from './useGuiComputers';
import { agentSelection, availableAgent } from '../../../../../../shared/conversation/guiAgentSelection';
import type { GuiCloudIdentity, GuiDeviceDirectory } from '../../../../../../shared/conversation/remote/types';

vi.mock('../../../api/backend', () => ({ invoke: vi.fn(), isDesktopApp: true, hasLocalBackend: true }));
vi.mock('../../../../../../shared/platform/localBackend', async () => await import('../../../api/backend'));
const identity = { baseUrl: 'https://cloud.example', userId: 'owner' };
const device = { deviceId: 'other', name: 'Work PC', platform: 'windows', online: true };
let root: Root;
let container: HTMLDivElement;
let options: Parameters<typeof useGuiComputers>[0];
let result: ReturnType<typeof useGuiComputers>;
const directory = (owner = identity): GuiDeviceDirectory => ({ identity: owner, currentDeviceId: 'this', devices: [device] });
function Harness() { result = useGuiComputers(options); return null; }
const render = () => act(async () => root.render(<Harness />));

beforeEach(() => {
  vi.useFakeTimers(); vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.mocked(invoke).mockReset().mockResolvedValue(directory());
  publishClientUpdate('devices', directory());
  options = { active: true, identity, login: vi.fn() };
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
});
afterEach(async () => { await act(async () => root.unmount()); clearClientUpdates(); container.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('keeps manual device reads single-flight and ignores a late response from the previous cloud owner', async () => {
  let finish!: (value: GuiDeviceDirectory) => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render();
  await act(async () => { result.refresh(); await vi.advanceTimersByTimeAsync(45_000); });
  expect(invoke).toHaveBeenCalledTimes(1);
  options.identity = { ...identity, userId: 'new-owner' };
  vi.mocked(invoke).mockResolvedValue({ ...directory(options.identity), devices: [] });
  await render();
  await act(async () => finish(directory()));
  expect(result.devices).toEqual([]);
  expect(result.loading).toBe(false);
});

it('retains the selected computer through offline events and clears it for another login', async () => {
  await render();
  await act(async () => result.choose(device));
  expect(result.current?.deviceId).toBe('other');
  await act(async () => publishClientUpdate('devices', { ...directory(), devices: [{ ...device, online: false }] }));
  await act(async () => { await vi.advanceTimersByTimeAsync(3_600_000); });
  expect(invoke).not.toHaveBeenCalled();
  expect(result.current?.online).toBe(false);
  expect(result.current?.deviceId).toBe('other');
  await act(async () => result.choose(null));
  await act(async () => result.choose({ ...device, online: false }));
  expect(result.current).toBeNull();
  options.identity = null; await render();
  expect(result.current).toBeNull(); expect(result.authenticated).toBe(false);
});

it('stops listening on leaving the page and can return to local even when a refresh fails', async () => {
  await render(); await act(async () => result.choose(device));
  vi.mocked(invoke).mockRejectedValue(new Error('private transport error'));
  await act(async () => result.refresh());
  expect(result.error).toBe('暂时无法读取电脑列表，请重试。');
  expect(result.current?.deviceId).toBe('other');
  options.active = false; await render();
  const count = vi.mocked(invoke).mock.calls.length;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); result.choose(null); });
  expect(invoke).toHaveBeenCalledTimes(count); expect(result.current).toBeNull();
});

it('honors the local setting and requires an online agent with Remote Command', async () => {
  const agent = { ...device, capabilities: ['remote-command'] };
  const other = { ...device, deviceId: 'direct' };
  const phone = { ...agent, deviceId: 'phone', platform: 'android' };
  const offline = { ...agent, deviceId: 'offline', online: false };
  publishClientUpdate('devices', { ...directory(), devices: [agent, other, offline], phones: [phone] });
  vi.mocked(invoke).mockResolvedValue({ ...directory(), devices: [agent, other, offline], phones: [phone] });
  await render();
  expect(result.localAgents).toBeUndefined();
  options.localAgents = true;
  await render();
  expect(availableAgent(phone)).toBe(false);
  for (const entry of [phone, other, offline, { ...other, capabilities: ['remote-command'] }]) {
    await act(async () => result.localAgents?.choose(entry));
    expect(result.localAgents?.current).toBeUndefined();
  }
  await act(async () => result.choose(other, phone));
  expect(result.phone).toEqual(phone);
  await act(async () => result.localAgents?.choose(agent));
  expect(result.current).toBeNull();
  expect(result.phone).toBeUndefined();
  expect(result.localAgents?.current).toEqual(agent);
  expect(agentSelection(result).label).toContain('Work PC');
  await act(async () => result.choose(agent));
  expect(result.current).toEqual(agent);
  expect(result.localAgents?.current).toBeUndefined();
});

const project = { ...device, deviceId: '00000000-0000-4000-8000-000000000001',
  name: 'Project PC', capabilities: ['remote-command'] };
const agent = { ...device, capabilities: ['remote-command'] };

it('opens the selected agent for a remote project, then uses the project PC itself on a direct click', async () => {
  publishClientUpdate('devices', { ...directory(), devices: [project, agent] });
  vi.mocked(invoke).mockResolvedValue({ ...directory(), devices: [project, agent] });
  await render();
  await act(async () => result.chooseAgent?.(project, agent));
  expect(result.current).toEqual(project);
  expect(result.workspaceHost).toEqual(agent);
  expect(result.agentRequest).toEqual({ agentId: agent.deviceId, project });
  const finishPrevious = result.finishAgentRequest;
  await act(async () => result.chooseAgent?.(project, project));
  await act(async () => finishPrevious?.());
  expect(result.current).toEqual(project);
  expect(result.workspaceHost).toEqual(project);
  expect(result.agentRequest).toEqual({ agentId: project.deviceId, project: null });
  await act(async () => result.finishAgentRequest?.());
  expect(result.agentRequest).toBeUndefined();
  expect(result.workspaceHost).toEqual(project);
  await act(async () => result.choose(null));
  expect(result.workspaceHost).toBeNull();
});

it('can use this PC as the agent for a different project and clears the selection on an account switch', async () => {
  publishClientUpdate('devices', { ...directory(), devices: [project] });
  vi.mocked(invoke).mockResolvedValue({ ...directory(), devices: [project] });
  await render();
  await act(async () => result.chooseAgent?.(project, null));
  expect(result.current).toEqual(project);
  expect(result.workspaceHost).toEqual(result.localDevice);
  expect(result.agentRequest).toEqual({ agentId: 'this', project });
  options.identity = { ...identity, userId: 'another-user' };
  await render();
  expect(result.workspaceHost).toBeNull();
  expect(result.agentRequest).toBeUndefined();
});

it.each(['other account', 'changed device id'] as const)(
  'forgets the local relay after a directory change (%s) instead of connecting to the old local ID', async change => {
    const initial = { ...directory(), devices: [project] };
    publishClientUpdate('devices', initial);
    vi.mocked(invoke).mockResolvedValue(initial);
    await render();
    await act(async () => result.chooseAgent?.(project, null));
    expect(result.workspaceHost?.deviceId).toBe('this');
    vi.mocked(invoke).mockResolvedValueOnce(change === 'other account'
      ? { ...initial, identity: { ...identity, userId: 'other' } }
      : { ...initial, currentDeviceId: 're-registered' });
    await act(async () => result.refresh());
    expect(result.workspaceHost).toBeNull();
    expect(result.agentRequest).toBeUndefined();
    await act(async () => result.refresh());
    expect(result.current).toBeNull();
  },
);

it('rechecks both computers against the current directory without restricting direct host switches', async () => {
  publishClientUpdate('devices', { ...directory(), devices: [project, agent] });
  vi.mocked(invoke).mockResolvedValue({ ...directory(), devices: [project, agent] });
  await render();
  const phone = { ...agent, platform: 'android' };
  for (const devices of [
    [project, device], [project, phone], [project, { ...agent, online: false }],
    [project], [{ ...project, online: false }, agent], [{ ...project, capabilities: [] }, agent],
  ]) {
    vi.mocked(invoke).mockResolvedValueOnce({ ...directory(), devices });
    await act(async () => result.refresh());
    await act(async () => result.chooseAgent?.(project, agent));
    expect(result.workspaceHost).toBeNull();
    expect(result.agentRequest).toBeUndefined();
  }
  await act(async () => result.chooseAgent?.(project, project));
  expect(result.workspaceHost?.deviceId).toBe(project.deviceId);
});

it('preserves a remote project choice when the optional Local entry is disabled', async () => {
  publishClientUpdate('devices', { ...directory(), devices: [project, agent] });
  vi.mocked(invoke).mockResolvedValue({ ...directory(), devices: [project, agent] });
  options.localAgents = true;
  await render();
  await act(async () => result.chooseAgent?.(project, agent));
  options.localAgents = false;
  await render();
  expect(result.workspaceHost).toEqual(agent);
  expect(result.agentRequest?.project).toEqual(project);
  await act(async () => result.choose(device));
  expect(result.agentRequest).toBeUndefined();
});

it('keeps a disconnected agent selected without rerouting, and forgets it when disabled or signed out', async () => {
  const agent = { ...device, capabilities: ['remote-command'] };
  const response = { ...directory(), devices: [agent] };
  publishClientUpdate('devices', response);
  vi.mocked(invoke).mockResolvedValue(response);
  options.localAgents = true;
  await render();
  await act(async () => result.localAgents?.choose(agent));
  await act(async () => publishClientUpdate('devices', { ...response, devices: [] }));
  expect(result.localAgents?.current).toEqual({ ...agent, online: false });
  options.localAgents = false;
  await render();
  expect(result.localAgents).toBeUndefined();
  options.localAgents = true;
  await render();
  expect(result.localAgents?.current).toBeUndefined();
  await act(async () => result.refresh());
  await act(async () => result.localAgents?.choose(agent));
  options.identity = null;
  await render();
  expect(result.localAgents).toBeUndefined();
  options.identity = identity;
  await render();
  expect(result.localAgents?.current).toBeUndefined();
});
