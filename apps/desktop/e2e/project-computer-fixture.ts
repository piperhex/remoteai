import { cliGitStatus, createCliGuiFixture } from './cli-gui-fixture';
import type { CliRequest } from '../../../shared/cli-gui/types';
import { object } from '../../../shared/remote-chat/protocol';

export const viewer = '00000000-0000-4000-8000-000000000001';
const root = 'F:/projects';
const checkout = root + '/storefront';
const parameters = new URLSearchParams(location.search);

export function computers() {
  const device = { deviceId: viewer, name: 'Windows 工作站', platform: 'windows', online: true, available: true };
  return [device, { ...device, name: 'MacBook', deviceId: crypto.randomUUID(), platform: 'macos', online: false },
    { ...device, name: 'Linux', deviceId: crypto.randomUUID(), platform: 'linux', available: false },
    { ...device, name: 'Pixel', deviceId: crypto.randomUUID(), platform: 'android' },
    ...Array.from({ length: parameters.has('manyProjects') ? 18 : 0 }, (_, i) =>
      ({ ...device, name: 'Studio ' + String(i + 1).padStart(2, '0'), deviceId: crypto.randomUUID() }))];
}

let contents = 'Windows project notes';
let revision = 'original';
const shell = { id: 'win-shell', cwd: checkout, shell: 'PowerShell', exited: false };
let shellOpen = false;
let completed: import('../../../shared/remote-chat/taskReview').ReviewCheck | undefined;
export function project(input: Record<string, unknown>) {
  switch (input.operation) {
    case 'guiProjects': return [{ cwd: checkout, label: 'storefront' }];
    case 'projectDirectories': {
      const directory = String(input.directory || '');
      if (!directory) return { directory, parent: null, truncated: false, shortcuts: { home: root },
        entries: ['C:/', 'F:/'].map(path => ({ name: path, path, directory: true })) };
      const children: Record<string, string[]> = {
        'C:/': ['docs', 'Users'], 'F:/': ['projects'], [root]: ['storefront', 'docs', 'reports'],
      };
      const prefix = directory.endsWith('/') ? directory : directory + '/';
      const names = children[directory] ?? ['src', 'tests'];
      const slash = directory.lastIndexOf('/');
      const parent = directory.endsWith('/') ? '' : directory.slice(0, slash === 2 ? 3 : slash);
      return { directory, parent, truncated: false,
        entries: names.map(name => ({ name, path: prefix + name, directory: true })) };
    }
    case 'projectFiles': {
      const directory = input.cwd === 'C:/docs' ? input.cwd : checkout;
      const names = directory === checkout ? ['README.md', 'notes.txt'] : ['guide.md'];
      return { directory, parent: null, truncated: false,
        entries: names.map(name => ({ name, directory: false, path: directory + '/' + name })) };
    }
    case 'projectFileBlame': return { status: 'untracked', revision, commits: [], ranges: [] };
    case 'projectFileRead': case 'projectFileWrite': {
      if (input.cwd !== checkout || input.path !== checkout + '/notes.txt') throw new Error('Wrong checkout');
      if (input.operation === 'projectFileWrite') {
        if (input.revision !== revision || typeof input.text !== 'string') throw new Error('Stale save');
        contents = input.text; revision = 'updated';
      }
      return { path: input.path, size: contents.length, text: contents, kind: 'text', readOnly: false, revision };
    }
    case 'guiGitWorkspace': return { ...cliGitStatus(checkout), branch: 'windows-main' };
    case 'guiGitChanges': return { cwd: checkout, files: [], branch: 'windows-main' };
    case 'guiTaskReview': {
      if (input.cwd !== checkout) throw new Error('Unexpected review target');
      if (input.action === 'run' && input.check === 'test' && input.revision === 'windows-ci') {
        completed = { kind: 'test', command: 'npm test', revision: 'windows-ci', status: 'passed',
          output: 'Windows checkout verified', exitCode: 0, startedAt: Date.now(), finishedAt: Date.now() };
        return completed;
      }
      if (input.action !== 'snapshot') throw new Error('Unexpected review action');
      return { revision: { id: 'windows-ci', head: null, branch: 'windows-main', dirty: true },
        commands: [{ kind: 'test', command: 'npm test' }], checks: completed ? [completed] : [] };
    }
    // The project terminal polls the host even while its renderer is still loading.
    case 'guiTerminalList': return shellOpen ? [shell] : [];
    case 'guiTerminalOpen': shellOpen = true; return shell;
    case 'guiTerminalClose': if (input.id === shell.id) shellOpen = false; return {};
    case 'guiTerminalRead': return { found: shellOpen, cursor: 1, truncated: false,
      events: !shellOpen || input.cursor ? [] : [{ type: 'output', data:
        [...new TextEncoder().encode('Windows PowerShell\r\nPS F:\\projects\\storefront> ')] }] };
    case 'guiTerminalResize': case 'guiTerminalWrite': return {};
    default: throw new Error('Unexpected project operation ' + input.operation);
  }
}

/** The Web-only fixture emulates the peer beyond the encrypted link. Desktop also tests the second connection. */
export function installWebProjectFixture() {
  const cli = createCliGuiFixture();
  window.demoHostRequest = async (request, _owner, dispatch) => {
    if (request.method === 'connect') {
      return { ...object(dispatch(request)), agentProjectsV1: true, codexProjectsV1: true, geminiProjectsV1: true };
    }
    const input = object(request.body);
    const commands = ['agentProjectForward', 'cliGui', 'remoteComputers'];
    if (!commands.includes(String(input.operation))) return dispatch(request);
    window.chatTest.demoState().operations.push(input);
    if (input.operation === 'cliGui') return cli.transport.request(input.request as CliRequest);
    if (input.operation === 'remoteComputers') return computers();
    if (input.deviceId !== viewer) throw new Error('Unexpected computer');
    return project(object(input.input));
  };
}
