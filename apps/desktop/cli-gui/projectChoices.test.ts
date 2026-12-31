import { expect, it } from 'vitest';
import type { ProjectEntry } from '../../../shared/chat/directory/projects';
import { desktopProjectChoices, localProjectPaths, remoteProjectChoices, type ProjectSources }
  from '../../../shared/cli-gui/projectChoices';
import type { CliSession, ExternalEngine } from '../../../shared/cli-gui/types';
import { projectKey } from '../../../shared/remote-chat/projectComputer';
import { emptySidebar } from '../../../shared/remote-chat/sidebar';

const computer = '11111111-1111-4111-8111-111111111111';
const otherComputer = '22222222-2222-4222-8222-222222222222';
const project = (key: string): ProjectEntry => ({
  key, kind: 'project', count: 2, label: '', loaded: 0, updatedAt: 42,
});
const session = (engine: ExternalEngine, cwd: string): CliSession => ({
  id: engine + cwd, engine, title: '', cwd, status: 'idle', model: 'test', updatedAt: '',
  archived: false, permissions: [],
});
const thread = (cwd: string) => ({ id: cwd, cwd, preview: '', updatedAt: 42 });
const cli: ProjectSources = { sessions: [
  session('claude', 'D:/Claude'), session('gemini', 'D:/Gemini'), session('claude', 'd:/SAVED'),
  session('claude', projectKey(computer, 'D:/Remote')), session('gemini', projectKey(otherComputer, 'D:/Other')),
  { ...session('claude', '/backing'), backing: true }, { ...session('gemini', '/archive'), archived: true },
], archived: false, projects: { claude: [project('project:D:/Claude-page'), project('members:group')],
  gemini: [project('project:D:/Gemini-page'), project('project:'), project('pinned')] } };
const host = { archived: false, threads: [thread('D:/Codex'), thread('D:/Moved'), thread('D:/Removed')] };

it('combines local projects, pins, overrides and both providers without reviving removed or remote paths', () => {
  const projects = localProjectPaths({ ...host, pinnedProjects: ['D:/Pinned'], projects: ['D:\\Saved'],
    projectOverrides: { 'D:/Moved': 'D:/New', 'D:/Removed': '' } }, cli);
  expect(projects).toEqual(['D:\\Saved', 'D:/Pinned', 'D:/Codex', 'D:/New', 'D:/Claude', 'D:/Gemini',
    'D:/Claude-page', 'D:/Gemini-page']);
});

it('keeps saved labels and discovers paged remote projects before individual conversations load', () => {
  const sidebar = { ...emptySidebar(), pinnedProjects: ['D:/Pinned'], projects: [
    project('project:D:/Codex-page'), project('ungrouped'), project('members:42')] };
  const threadInfo = { projectName: '', title: '', running: false };
  sidebar.threads['D:/Moved'] = { ...threadInfo, cwd: 'D:/New' };
  sidebar.threads['D:/Removed'] = { ...threadInfo, cwd: '' };
  const saved = { cwd: 'D:\\Saved', label: 'My project' };
  const result = remoteProjectChoices({ ...host, sidebar }, cli, [saved]);
  expect(result[0]).toEqual(saved);
  expect(result.map(item => item.cwd)).toEqual(['D:\\Saved', 'D:/Pinned', 'D:/Codex', 'D:/New', 'D:/Codex-page',
    'D:/Claude', 'D:/Gemini', 'D:/Claude-page', 'D:/Gemini-page']);
});

it('shows edited labels before opening the picker, scoped to the agent and behind saved names', () => {
  const sidebar = { ...emptySidebar(), projects: [
    { ...project('project:d:/codex'), label: 'Inbox' },
    { ...project('project:D:/Not-loaded'), label: 'Archive' },
  ] };
  sidebar.threads['D:/Moved'] = { cwd: 'D:/New', projectName: 'Work', title: '', running: false };
  const state = { ...host, sidebar, threads: [...host.threads, thread(projectKey(computer, 'D:/Codex'))] };
  expect(desktopProjectChoices(state, undefined, []).map(row => row.label))
    .toEqual(['Inbox', 'Work', 'Removed', 'Archive']);
  expect(desktopProjectChoices(state, undefined, [{ cwd: 'D:/Codex', label: 'Saved' }])[0].label).toBe('Saved');
  expect(desktopProjectChoices(state, undefined, [], computer)).toEqual([{ cwd: 'D:/Codex', label: 'Codex' }]);
});

it('only unwraps projects from the selected project computer, keeping Windows path aliases distinct by device', () => {
  const state = { ...host, threads: [thread('D:/Local'), thread(projectKey(computer, 'D:/Codex'))],
    sidebar: emptySidebar() };
  const saved = { cwd: 'd:/remote', label: 'Saved on this computer' };
  const fromComputer = remoteProjectChoices(state, cli, [saved], computer);
  expect(fromComputer).toEqual([saved, { cwd: 'D:/Codex', label: 'Codex' }]);
  expect(remoteProjectChoices(state, cli, [], otherComputer)).toEqual([{ cwd: 'D:/Other', label: 'Other' }]);
});

it('keeps identical folder names on the agent and two project computers scoped to the chosen host', () => {
  const state = { ...host, threads: [thread('D:/agent/site')], sidebar: emptySidebar() };
  const sources = { ...cli, projects: {}, sessions: [
    session('claude', projectKey(computer, 'D:/first/site')),
    session('gemini', projectKey(otherComputer, 'D:/second/site')),
  ] };
  for (const [device, cwd] of [[undefined, 'D:/agent/site'], [computer, 'D:/first/site'],
    [otherComputer, 'D:/second/site']] as const) {
    expect(remoteProjectChoices(state, sources, [], device)).toEqual([{ cwd, label: 'site' }]);
  }
});

it('does not surface archived or unassigned folders as active projects', () => {
  expect(remoteProjectChoices({ ...host, sidebar: emptySidebar(), archived: true },
    { ...cli, archived: true }, [])).toEqual([]);
  expect(localProjectPaths({ ...host, projectOverrides: {}, threads: [thread('')], projects: [], pinnedProjects: [] }))
    .toEqual([]);
});
