// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { flattenGroupingTree, groupingTree } from '../../../../../shared/chat/groups/tree';
import { memberGroup } from '../../../../../shared/chat/groups/model';
import { mutateGrouping } from '../../../../../shared/chat/groups/mutations';
import { projectKey, sectionId } from '../../../../../shared/chat/directory/projects';
import { distinctProjectPaths, hasProjectPath, projectDisplayPath, projectIdentity }
  from '../../../../../shared/chat/projectPaths';
import { readProjects, saveProject } from '../../../../../shared/conversation/projectCatalog';
import { projectThreadGroups } from '../../../../../shared/remote-chat/sidebar';
import type { Thread } from '../../../../../shared/conversation/types';
import { GuiController } from './controller';
import { initialState } from './preferences';
import { codexIndex, pinnedChatCounts } from './projectIndex';
import { SidebarBridge } from './sidebarBridge';
import { threadGroups } from './threadGroups';

const path = 'F:\\projects\\remoteai';
const extended = '\\\\?\\' + path;
const variant = 'f:/Projects/RemoteAI/';
const other = 'D:\\projects\\remoteai';
const thread = (id: string, cwd: string, updatedAt = 1): Thread => ({ id, cwd, updatedAt, preview: id });
beforeEach(() => localStorage.clear());

it('keeps path spelling for use on disk and only folds ordinary Windows paths for comparison', () => {
  const aliases = [extended, path, variant, '//?/F:/projects/remoteai'];
  expect(distinctProjectPaths([...aliases, other, '/Work/app', '/work/app']))
    .toEqual([path, other, '/Work/app', '/work/app']);
  expect(projectDisplayPath('\\\\?\\F:\\')).toBe('F:\\');
  expect(projectIdentity('F:\\')).not.toBe(projectIdentity('f:'));
  expect(projectIdentity('\\\\?\\UNC\\Server\\Share\\Work')).toBe(projectIdentity('//server/share/work/'));
  for (const value of ['\\\\?\\Volume{abc}\\repo', '\\\\.\\pipe\\app', '\\\\?\\F:\\repo.\\code',
    '\\\\?\\F:\\repo ', '/home/Case', '/home/case', '']) {
    expect(projectDisplayPath(value)).toBe(value);
    expect(projectIdentity(value)).toBe(value);
  }
});

it('combines recent paths, the cold index and loaded chats without merging different checkouts', () => {
  localStorage.setItem('codex-switch:gui', JSON.stringify({ projects: [path, extended] }));
  const threads = [thread('loaded', path, 3), thread('history', extended, 2), thread('other', other)];
  const state = { ...initialState(), threads };
  const index = codexIndex([...threads, thread('cold', variant)], state, false, true);
  expect(index.headings()).toHaveLength(2);
  const directory = new Map(index.headings().map(item => [sectionId(item.key), item]));
  const input = threadGroups(state).map(group => ({ ...group, data: group.threads }));
  const groups = flattenGroupingTree(groupingTree(input, state.grouping, directory), new Set());
  expect(groups.map(group => [group.cwd, group.data.map(t => t.id)])).toEqual([
    [path, ['loaded', 'history']], [other, ['other']],
  ]);
  expect(index.entry(projectKey(path))).toMatchObject({ count: 3, loaded: 2 });
  expect(index.select({ keys: [projectKey(path)], limit: 5 }, 5)).toEqual(['cold']);
  expect(threads[1].cwd).toBe(extended);
});

it('keeps the same heading when a live update changes the spelling after paging', () => {
  const state = { ...initialState(), projects: [path], pinnedProjects: [variant] };
  const index = codexIndex([thread('one', variant), thread('other', other, 20)], state, false);
  expect(index.headings().map(item => item.key)).toEqual([projectKey(path), projectKey(other)]);
  index.mark('one');
  index.upsert({ ...thread('one', path, 2), key: projectKey(extended) });
  expect(index.entry(projectKey(path))).toMatchObject({ loaded: 1, count: 1, updatedAt: 2 });
  expect(index.select({ keys: [projectKey(path)], limit: 30 }, 30)).toEqual([]);
  expect(hasProjectPath(state.pinnedProjects, extended)).toBe(true);
  expect(hasProjectPath(state.pinnedProjects, other)).toBe(false);
});

it('counts separate pins even on unloaded pages without double counting pins kept under their project', () => {
  const threads = [thread('loaded', extended), thread('grouped', other), thread('regular', path)];
  const state = { ...initialState(), threads, pins: ['loaded', 'cold', 'grouped'],
    grouping: { groups: [{ id: 'work', name: 'Work', parentId: null }], projects: { [other]: 'work' }, threads: {} } };
  const index = codexIndex([...threads, thread('cold', variant)], state, false, true);
  const id = sectionId(projectKey(path));
  expect([...pinnedChatCounts(state)]).toEqual([[id, 1]]);
  expect([...pinnedChatCounts(state, index)]).toEqual([[id, 2]]);
  expect(index.entry(projectKey(other))?.count).toBe(1);
});

it('reassigns a project once while retaining individual conversation overrides', () => {
  const groups = ['client', 'work'].map(id => ({ id, name: id, parentId: null }));
  const old = { groups, projects: { [extended]: 'client', [other]: 'client' }, threads: { kept: 'client' } };
  const member = { kind: 'thread' as const, id: 'one', title: 'one', cwd: variant };
  expect(memberGroup(old, member)).toBe('client');
  const next = mutateGrouping(old, { action: 'assign', groupId: 'work',
    targets: [variant, path].map(id => ({ kind: 'project', id })) });
  expect(next.projects).toEqual({ [path]: 'work', [other]: 'client' });
  expect(memberGroup(next, member)).toBe('work');
  expect(memberGroup(next, { ...member, id: 'kept' })).toBe('client');
  const cleared = mutateGrouping(next, { action: 'assign', groupId: null,
    targets: [{ kind: 'project', id: variant }] });
  expect(cleared.projects).toEqual({ [other]: 'client' });
  expect(cleared.threads).toEqual(old.threads);
});

it('restores aliases, pins, detached chats and explicit group membership, and saves a single recent path', () => {
  localStorage.setItem('codex-switch:gui', JSON.stringify({ projects: [extended, path], cwd: extended,
    pinnedProjects: [extended, path], projectOverrides: { assigned: extended, detached: '' }, pins: ['kept'] }));
  localStorage.setItem('codex-switch:gui-projects', JSON.stringify([{ path: extended, name: 'Client' }]));
  localStorage.setItem('codex-switch:gui-custom-groups', JSON.stringify({
    groups: [{ id: 'work', parentId: null, name: 'Work' }], projects: { [extended]: 'work' },
    threads: { separate: 'work' },
  }));
  const controller = new GuiController();
  const state = controller.getSnapshot();
  expect(state).toMatchObject({ projects: [path], settings: { cwd: path }, pinnedProjects: [path],
    pins: ['kept'], projectOverrides: { assigned: path, detached: '' },
    grouping: { projects: { [path]: 'work' }, threads: { separate: 'work' } } });
  expect(readProjects()).toEqual([{ path, name: 'Client' }]);
  const index = codexIndex([thread('kept', extended), thread('separate', path),
    thread('assigned', other), thread('detached', extended)], state, false, true);
  expect(index.entry(projectKey(path))).toMatchObject({ count: 2, label: 'Client' });
  expect(index.get('separate')?.key).toBe('members:work');
  expect(index.get('detached')?.cwd).toBe('');
  controller.setProject(extended);
  expect(controller.getSnapshot().projects).toEqual([path]);
  expect(initialState().settings.cwd).toBe(path);
  controller.projectActions.pin(extended);
  expect(initialState().pinnedProjects).toEqual([]);
  controller.dispose();
});

it('publishes one named network share to remote sidebars without changing the underlying threads', () => {
  const share = '\\\\server\\share\\work';
  const unc = '\\\\?\\UNC\\server\\share\\work';
  saveProject({ path: share, name: 'Team' });
  saveProject({ path: unc, name: 'Team' });
  expect(readProjects()).toEqual([{ path: share, name: 'Team' }]);
  const threads = [thread('a', unc), thread('b', share)];
  const state = { ...initialState(), threads };
  const bridge = new SidebarBridge();
  const detach = bridge.attach({ getSnapshot: () => state, subscribe: () => () => true,
    readState: { markRemoteRead: vi.fn() } as never });
  expect(bridge.snapshot().threads.a).toMatchObject({ cwd: share, projectName: 'Team' });
  expect(projectThreadGroups(threads, bridge.snapshot())).toMatchObject([{ cwd: share, label: 'Team', data: threads }]);
  detach();
});
