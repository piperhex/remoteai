import type { Page } from '@playwright/test';
import { hostedEventsFixture } from '../scripts/hosted-ws-fixture.mjs';

type Body = { action: string; command?: string; id?: string; token?: string; cursor?: number;
  args?: { id?: string; request?: { type?: string; data?: string; path?: string; offset?: number; length?: number } } };
export async function hostedTerminalFixture(page: Page) {
  const requests: Body[] = [];
  const events: { sequence: number; channel: string; payload: unknown }[] = [];
  const streams = new Map([['fixture-stream', { events, token: 'fixture-owner' }]]);
  const socket = hostedEventsFixture({ streams, key: 'hosted-terminal-smoke-test-key' });
  await socket.route(page);
  const text = '# Hosted SSH\n\nFiles are read by the connected client.\n';
  const output = (data: string) => {
    events.push({ sequence: events.length + 1, channel: 'onEvent',
      payload: { type: 'output', data: [...new TextEncoder().encode(data)] } });
    socket.flush();
  };
  await page.route('**/__codex_switch__/streams', async route => {
    const body = route.request().postDataJSON() as Body;
    requests.push(body);
    let result: unknown = null;
    if (body.action === 'open') {
      const ssh = body.command === 'codex_gui_ssh_open';
      result = { id: 'fixture-stream', token: 'fixture-owner', result: {
        id: ssh ? 'ssh-fixture' : 'local-fixture', cwd: '/srv/project', shell: ssh ? 'SSH' : 'PowerShell',
        ...(ssh ? { ssh: { host: 'ssh.fixture.invalid', port: 22, username: 'fixture' } } : {}),
      } };
      output(ssh ? 'Connected through Remote AI\r\nfixture@host:/srv/project$ '
        : 'Windows PowerShell\r\nPS C:\\project> ');
    } else if (body.action !== 'invoke' && body.action !== 'close') {
      throw new Error('Unexpected HTTP stream read');
    } else if (body.command === 'codex_gui_ssh_files') {
      const request = body.args?.request;
      result = request?.type === 'list' ? { type: 'list', path: '/srv/project', truncated: false, entries: [
        { name: 'README.md', path: '/srv/project/README.md', directory: false, size: text.length },
        { name: 'src', path: '/srv/project/src', directory: true, size: 0 },
      ] } : { type: 'file', data: Buffer.from(text.slice(request?.offset || 0,
        (request?.offset || 0) + (request?.length || text.length))).toString('base64') };
    } else if (body.args?.request?.type === 'write') output(body.args.request.data || '');
    await route.fulfill({ json: { ok: true, result } }).catch(() => undefined);
  });
  return { requests, output, push: socket.stats };
}
