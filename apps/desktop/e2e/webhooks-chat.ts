import { expect, type Page } from '@playwright/test';
import { relay } from './android-display-host';
import { commands, navigation } from './library-reference-host';
import { preferences } from './mind-map-support';
import { HookFixture, local, remote, start, type Mode } from './webhooks-fixture';
import type { WebhookRequest } from '../../../shared/webhooks/protocol';

export type Client = Mode | 'phone';
type ChatRequest = Record<string, unknown>;
type LocalArgs = Parameters<ReturnType<typeof commands>>[1];

async function dashboard(page: Page, endpoint: string, fixture: HookFixture, operations: ChatRequest[]) {
  const host = commands([]);
  await page.exposeFunction('referenceCommand', (command: string, args: LocalArgs) => {
    if (command === 'cloud_webhooks') return fixture.respond(args.request as unknown as WebhookRequest);
    if (command === 'codex_gui_devices') return {
      currentDeviceId: local, currentDeviceName: 'Studio PC', currentDevicePlatform: 'windows',
      identity: { baseUrl: 'https://fixture.test', userId: 'owner' },
      devices: [{ deviceId: remote, name: 'Office PC', platform: 'windows', online: true }],
    };
    if (command === 'codex_gui_request') {
      operations.push(args.request);
      if (args.request.operation === 'send') return { data: { turn: { id: 'review', status: 'inProgress' } } };
    }
    return host(command, args);
  });
  await page.route('**/src/remoteChat/sessionCipher.ts*', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/import \{ isDesktopApp \} from [^;]+;/,
      'const isDesktopApp = false;');
    return route.fulfill({ response, body });
  });
  await page.routeWebSocket('wss://fixture.test/**', () => {});
  await preferences(page, 14, false);
  await page.goto('/e2e/remote-gui-harness.html?ports&references&webhooks&socket=' + encodeURIComponent(endpoint));
  await navigation(page, 'local', 'Agent Hub').click({ timeout: 45_000 });
}

async function remoteHost(page: Page, endpoint: string) {
  const host = await page.context().newPage();
  await host.route('**/src/remoteChat/sessionCipher.ts*', route => route.fulfill({
    contentType: 'application/javascript', body: 'export const desktopSessionCrypto = {};',
  }));
  await host.goto('/e2e/chat-harness.html?role=desktop&demo&device=' + remote + '&title=发布准备&blocked=true&socket='
    + encodeURIComponent(endpoint));
  await expect(host.locator('#status')).toHaveText('registered');
  await page.bringToFront();
  return host;
}

export async function withInbox(page: Page, mode: Client, exercise: (fixture: HookFixture,
  requests: () => Promise<ChatRequest[]>, host: Page) => Promise<void>) {
  const connection = await relay(page.context());
  const host = mode === 'local' ? undefined : await remoteHost(page, connection.endpoint);
  const fixture = new HookFixture();
  const operations: ChatRequest[] = [];
  fixture.chat = { threadId: mode === 'local' ? 'plan' : 'demo-chat-' + remote, name: '发布准备', cwd: '' };
  fixture.create(mode === 'local' ? local : remote);
  fixture.receive(19);
  fixture.inboxPageSize = 7;
  const errors: Error[] = [];
  page.on('pageerror', error => { console.error(error.stack); errors.push(error); });
  try {
    if (mode === 'local' || mode === 'remote') {
      await dashboard(page, connection.endpoint, fixture, operations);
      if (mode === 'remote') {
        await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
        await page.getByRole('button', { name: '切换设备', exact: true }).click();
        await page.getByRole('region', { name: '设备列表' }).getByRole('button', { name: /Office PC/ }).click();
      }
    } else {
      await start(page, mode, fixture, 14, false, connection.endpoint);
      await navigation(page, mode, 'Agent Hub').click();
    }
    await (host ?? page).evaluate(() => { window.discoveryAgent = { deliveries: [] }; });
    const requests = async () => {
      // The local document fixture handles uploads before the ordinary GUI request recorder runs.
      const list = host ? await host.evaluate(() => window.chatTest.demoState().operations)
        : [...operations, ...await page.evaluate(() => window.discoveryAgent?.deliveries ?? [])];
      const sending = ['start', 'send', 'steer', 'queueEnqueue', 'sendBatch'];
      return list.filter(item => sending.includes(String(item.operation)));
    };
    await exercise(fixture, requests, host ?? page);
    expect(errors).toEqual([]);
  } finally {
    await host?.close();
    await connection.close();
  }
}
