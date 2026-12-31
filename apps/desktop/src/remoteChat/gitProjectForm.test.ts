import { expect, it } from 'vitest';
import {
  connection, createTask, hostOf, initialForm, projectParent, serverUrl, suggestedFolder, toggleLogin, tokenPage,
} from '../../../../shared/remote-chat/gitExtras/projectForm';

it('suggests a sibling checkout on the project computer and preserves drive roots', () => {
  expect(projectParent('C:/workspace')).toBe('C:/');
  expect(projectParent('/project')).toBe('/');
  expect(projectParent('/users/alex/project/')).toBe('/users/alex');
  expect(suggestedFolder('C:/', 'git@github.com:team/app.git')).toBe('C:/app');
  expect(suggestedFolder('/dev/projects', 'ssh://git@server:2022/group/mobile.git')).toBe('/dev/projects/mobile');
  expect(suggestedFolder('/dev/projects/', 'https://host/projects/a%20b.git/')).toBe('/dev/projects/a b');
  for (const name of ['.git', '%2egit', '%2e%2e', 'a%2fb', 'a%5cb', '%00', '%ZZ']) {
    expect(suggestedFolder('/work', 'https://host/team/' + name)).toBe('');
  }
});

it('only opens token creation on the server chosen by the user', () => {
  expect(hostOf('git@source.example:org/repo')).toBe('source.example');
  expect(hostOf('ssh://git@source.example:2200/org/repo')).toBe('source.example:2200');
  expect(tokenPage('gitlab', 'https://git.example:8443/path/'))
    .toBe('https://git.example:8443/path/-/user_settings/personal_access_tokens');
  expect(tokenPage('github', 'https://github.com')).toBe('https://github.com/settings/tokens/new');
  for (const server of ['http://example.com', 'https://secret@example.com', 'https://host/path?q=a',
    'https://example.com#test', 'https://host\\example.com', 'https://', 'javascript:alert(1)']) {
    expect(serverUrl(server)).toBe('');
    expect(tokenPage('gitlab', server)).toBe('');
  }
});

it('never includes credentials in an initialization task, even after switching from clone', () => {
  const form = { ...initialForm(), url: 'https://github.com/org/repo.git' };
  const login = { ...form, ...toggleLogin(form) };
  expect(login.username).toBe('x-access-token');
  expect(connection(login)).toBeUndefined();
  const ready = { ...login, secret: 'fixture' };
  expect(connection(ready)?.identity.method).toBe('https');
  expect(createTask({ ...ready, mode: 'init' })).toEqual({ kind: 'init', branch: 'main' });
  expect(createTask({ ...ready, shallow: true, depth: '1.5' })).toBeUndefined();
  expect(createTask({ ...ready, shallow: true, depth: '42' })).toMatchObject({ kind: 'clone', depth: 42 });
  expect(toggleLogin(ready)).toMatchObject({ method: 'system', secret: '', remember: false });
});

it('only submits the selected account repository by opaque session handle', () => {
  const url = 'https://gitlab.com/team/repository.git';
  const form = { ...initialForm(), url, account: { kind: 'repositories' as const, session: 'id', more: false,
    username: 'fixture', items: [{ name: 'team/repository', url, private: true }] } };
  expect(connection(form)).toEqual({ url, identity: { method: 'account', session: 'id' } });
  expect(connection({ ...form, url: 'https://another.example/unknown.git' })).toBeUndefined();
});
