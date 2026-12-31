import { expect, it } from 'vitest';
import { conversation } from '../../../../../shared/conversation/events';
import { localProjectRunning, remoteProjectRunning } from '../../../../../shared/conversation/projectBranchActivity';
import { initialChatState } from '../../../../../shared/remote-chat/client/types';
import { projectKey } from '../../../../../shared/remote-chat/projectComputer';
import { emptySidebar } from '../../../../../shared/remote-chat/sidebar';
import { initialState } from './preferences';

const cwd = 'F:/projects/App';
const sibling = { id: 'sibling', preview: '', updatedAt: 1, cwd };
const elsewhere = '/project/other';

it('matches the effective project of a live local conversation and releases it after completion', () => {
  const state = initialState();
  const sidebar = emptySidebar();
  state.conversations.sibling = { ...conversation(sibling), activeTurn: 'turn' };
  state.projectOverrides.sibling = 'F:/other';
  expect(localProjectRunning(cwd, state, sidebar)).toBe(false);
  expect(localProjectRunning('f:\\Other\\', state, sidebar)).toBe(true);
  state.conversations.sibling.activeTurn = null;
  expect(localProjectRunning('F:/other', state, sidebar)).toBe(false);
  state.pendingRequest = { threadId: 'sibling', startedAtMs: 1 };
  expect(localProjectRunning('F:/other', state, sidebar)).toBe(true);
});

it('respects hidden activity, distinct worktrees, Windows path aliases, and Unix case', () => {
  const state = initialChatState();
  state.sidebar.threads.sibling = { title: '', projectName: '', running: true, cwd: 'f:\\Projects\\APP\\' };
  expect(localProjectRunning(cwd, initialState(), state.sidebar)).toBe(true);
  expect(remoteProjectRunning(cwd, state)).toBe(true);
  expect(remoteProjectRunning(cwd + '-worktree', state)).toBe(false);
  state.sidebar.threads.sibling.cwd = '/Projects/app/';
  expect(remoteProjectRunning('/Projects/app', state)).toBe(true);
  expect(remoteProjectRunning('/projects/app', state)).toBe(false);
});

it('keeps identical paths on different computers independent', () => {
  const state = initialChatState();
  const device = '00000000-0000-4000-8000-000000000001';
  const other = '00000000-0000-4000-8000-000000000002';
  state.threads = [{ ...sibling, cwd: projectKey(device, cwd), status: { type: 'active' } }];
  expect(remoteProjectRunning(projectKey(device, 'f:/projects/app'), state)).toBe(true);
  expect(remoteProjectRunning(projectKey(other, cwd), state)).toBe(false);
  expect(remoteProjectRunning(cwd, state)).toBe(false);
});

it('keeps approvals, active goals and compaction scoped to the owning project', () => {
  const state = initialChatState();
  state.threads = [sibling];
  state.approvals = [{ method: 'requestApproval', params: { threadId: sibling.id } }];
  expect(remoteProjectRunning(cwd, state)).toBe(true);
  expect(remoteProjectRunning(elsewhere, state)).toBe(false);
  state.approvals = [];
  state.compacting = sibling.id;
  expect(remoteProjectRunning(cwd, state)).toBe(true);
  state.compacting = undefined;
  state.goals = { sibling: { threadId: sibling.id, status: 'active', objective: '', createdAt: 1,
    updatedAt: 1, tokenBudget: null, tokensUsed: 0, timeUsedSeconds: 0 } };
  expect(remoteProjectRunning(cwd, state)).toBe(true);
  expect(remoteProjectRunning(elsewhere, state)).toBe(false);
  state.goals.sibling!.status = 'paused';
  expect(remoteProjectRunning(cwd, state)).toBe(false);
});

it('tracks CLI and backing sessions even when the visible conversation is idle', () => {
  const session = { cwd, id: 'cli', engine: 'claude' as const, title: '', model: '', status: 'running',
    updatedAt: '', archived: false, permissions: [], permissionCount: 0, backing: true };
  const cli = { sessions: [session] };
  expect(localProjectRunning(cwd, initialState(), emptySidebar(), cli)).toBe(true);
  expect(remoteProjectRunning(elsewhere, initialChatState(), cli)).toBe(false);
  session.status = 'idle';
  session.permissionCount = 1;
  expect(remoteProjectRunning(cwd, initialChatState(), cli)).toBe(true);
  session.permissionCount = 0;
  expect(remoteProjectRunning(cwd, initialChatState(), cli)).toBe(false);
});
