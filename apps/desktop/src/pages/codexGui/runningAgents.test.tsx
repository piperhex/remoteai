// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useRunningAgents } from '../../../../../shared/conversation/runningAgents/useRunningAgents';
import { agentDuration, agentMeanTps, agentModel, agentName, agentProgress, agentTokens, groupAgents,
  type ReadRunningAgents, type RunningAgent } from '../../../../../shared/conversation/runningAgents/model';

const agent: RunningAgent = {
  id: 'frontend-1', path: '/root/frontend', nickname: 'Ada', model: 'gpt-6', reasoningEffort: 'high',
  parentId: 'parent', rootTurnId: 'turn-1', status: 'running', elapsedMs: 155000, totalTokens: 18200,
  metrics: { totalOutputTokens: 400, totalOutputTimeMs: 4000, outputRequestCount: 2 },
  activity: { toolCount: 12, fileCount: 3, files: [], message: 'Editing login', activeTool: null },
};
let root: Root;
let result: ReturnType<typeof useRunningAgents>;
function Probe({ read, ids }: { read?: ReadRunningAgents; ids: string[] }) {
  result = useRunningAgents(read, ids);
  return null;
}
const show = (read?: ReadRunningAgents, ids = ['parent']) =>
  act(async () => root.render(<Probe read={read} ids={ids} />));
const advance = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('shows child identity, public progress, total tokens and elapsed time without host clock skew', () => {
  expect(agentName(agent)).toBe('frontend');
  expect(agentName({ ...agent, path: null })).toBe('Ada');
  expect(agentModel(agent)).toBe('GPT-6 · high');
  expect(agentProgress(agent)).toBe('Editing login');
  expect(agentTokens(18200)).toBe('18.2k Tokens');
  expect(agentDuration(agent, -9999)).toBe('02:35');
  expect(agentDuration(agent, 3601000)).toBe('01:02:36');
  expect(agentDuration({ ...agent, status: 'completed' }, 3601000)).toBe('02:35');
  expect(agentDuration({ ...agent, elapsedMs: null }, 5000)).toBe('—');
});

it('groups children exactly once and includes zero speed but ignores unmeasured speed', () => {
  const other = { ...agent, id: 'nested', metrics: null };
  const inactive = { ...agent, id: 'zero', metrics: { ...agent.metrics!, totalOutputTokens: 0 } };
  const { byParent, children } = groupAgents([agent, other, inactive, agent, { ...agent, id: 'parent' }]);
  expect([...children]).toEqual(['frontend-1', 'nested', 'zero']);
  expect(agentMeanTps(byParent.get('parent')!)).toBe(50);
  expect(agentMeanTps([other])).toBeNull();
});

it('coalesces parents, bounds batches, ignores unsolicited results and clears removed groups', async () => {
  const read = vi.fn<ReadRunningAgents>().mockResolvedValue([agent, { ...agent, id: 'unknown', parentId: 'other' }]);
  await show(undefined);
  expect(result.byParent.size).toBe(0);
  await show(read, ['parent', 'parent', ...Array.from({ length: 100 }, (_, i) => 'thread-' + i)]);
  expect(read.mock.calls.map(([ids]) => ids.length)).toEqual([100, 1]);
  expect(result.children.size).toBe(1);
  expect(result.byParent.get('parent')).toEqual([agent]);
  await show(read, []);
  await advance(4000);
  expect(read).toHaveBeenCalledTimes(2);
  expect(result.byParent.size).toBe(0);
});

it('does not overlap slow reads on collapse, reopen or visibility change', async () => {
  let finish!: (agents: RunningAgent[]) => void;
  const read = vi.fn<ReadRunningAgents>().mockReturnValueOnce(new Promise(done => { finish = done; }))
    .mockResolvedValue([agent]);
  await show(read);
  await show(undefined);
  await show(read);
  await advance(6000);
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => finish([]));
  expect(result.byParent.get('parent')).toEqual([agent]);
  const visible = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  await advance(6000);
  expect(read).toHaveBeenCalledTimes(2);
  visible.mockReturnValue(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(read).toHaveBeenCalledTimes(3);
});

it('keeps a stale snapshot on failure and drops it when a new device connects', async () => {
  let release!: (agents: RunningAgent[]) => void;
  const read = vi.fn<ReadRunningAgents>().mockResolvedValueOnce([agent])
    .mockRejectedValueOnce(new Error('offline')).mockReturnValueOnce(new Promise(done => { release = done; }));
  await show(read);
  expect(result.stale).toBe(false);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(result.stale).toBe(true);
  expect(result.byParent.get('parent')).toEqual([agent]);
  await act(async () => { document.dispatchEvent(new Event('visibilitychange')); });
  await show(async () => [{ ...agent, id: 'replacement' }]);
  expect(result.stale).toBe(false);
  await act(async () => release([agent]));
  expect([...result.children]).toEqual(['replacement']);
});
