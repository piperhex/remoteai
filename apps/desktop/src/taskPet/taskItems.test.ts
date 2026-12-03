import { describe, expect, it } from 'vitest';
import { connectedPetTasks, localTaskItems, remoteTaskItems } from '../../../../shared/companionPet/taskItems';
import { initialChatState } from '../../../../shared/remote-chat/client/types';
import { emptySidebar } from '../../../../shared/remote-chat/sidebar';
import { initialState } from '../pages/codexGui/preferences';
import { scopedTasks } from './targets';

const thread = { id: 'task', cwd: '/', name: 'Build', preview: '', updatedAt: 24 };
const sidebar = { ...emptySidebar(), threads: { task: { title: 'Build', cwd: '/', projectName: '', running: true } } };
const approval = { method: 'item/tool/requestUserInput', id: 'approval', params: { threadId: 'task' } };

describe('task pet activity', () => {
  it('tracks outstanding approvals and another host’s failed unread receipt outside the current listing', () => {
    const local = { ...initialState(), approvals: [approval], threads: [] };
    expect(localTaskItems(local, sidebar)).toMatchObject([{ id: 'task', status: 'waiting' }]);
    const remote = { ...initialChatState(), ready: true, sidebar: { ...sidebar,
      threads: { task: { ...sidebar.threads.task, running: false } },
      readState: { task: { turnId: 't1', unread: true, failed: true } } } };
    expect(remoteTaskItems(remote)).toMatchObject([{ id: 'task', status: 'error' }]);
    remote.sidebar.readState.task.unread = false;
    expect(remoteTaskItems(remote)).toEqual([]);
  });
  it('shows pending async questions and removes offline activity', () => {
    const state = { ...initialChatState(), ready: true, threads: [thread], selected: { ...thread, turns: [
      { id: 'turn', status: 'completed', items: [{ id: 'q1', type: 'agentMessage', delivery: 'async' as const,
        questions: [{ title: 'Continue?' }] }] },
    ] } };
    expect(remoteTaskItems(state)).toMatchObject([{ id: 'task', status: 'waiting' }]);
    expect(remoteTaskItems({ ...state, ready: false })).toEqual([]);
  });
  it('keeps colliding thread ids independently navigable across accounts and devices', () => {
    const item = { id: 'task', title: 'My task', status: 'waiting' as const };
    const local = scopedTasks([item])[0];
    const remote = scopedTasks([item], { name: 'Office', accountScope: 'cloud', deviceId: 'office' })[0];
    expect(remote.item.id).not.toBe(local.item.id);
    expect(remote.target).toEqual({ threadId: 'task', accountScope: 'cloud', deviceId: 'office' });
  });
  it('retains only the completed turn identity when a background computer unloads its history', () => {
    const computer = {};
    const ready = { ...initialChatState(), ready: true, selected: { ...thread,
      turns: [{ id: 'done', status: 'completed', items: [] }] } };
    expect(connectedPetTasks(computer, ready)).toMatchObject([{ completedTurn: 'done', replyOnly: true }]);
    const unloaded = { ...ready, selected: thread };
    expect(connectedPetTasks(computer, unloaded)).toMatchObject([{ id: 'task', completedTurn: 'done' }]);
    expect(connectedPetTasks({}, unloaded)).toEqual([]);
    expect(connectedPetTasks(computer, { ...unloaded, selected: { ...thread, updatedAt: 25 } })).toEqual([]);
    expect(connectedPetTasks(computer, unloaded)).toEqual([]);
  });
});
