import { expect, type Page } from '@playwright/test';
import type { MapUpdate } from '../../../shared/mind-map/model';
import type { ReplicaChange } from '../../../shared/replicas/model';
import type { SshProfile } from '../../../shared/terminal/sshProfiles';
import { connectWebComputer, relay } from './android-display-host';
import { cloudStorage, preferences, startWeb } from './mind-map-support';
import { MapCatalog } from './mind-map-catalog';
import { Directory, type Mode } from './replica-support';

export const profile: SshProfile = { id: 'dev', name: '开发服务器', host: 'dev.example.test',
  port: 22, username: 'developer', auth: 'key', revision: 1 };
const libraries = () => ({ notes: new Directory(), boards: new Directory(), workbooks: new Directory() });
type Library = keyof ReturnType<typeof libraries>;
export const desktop = (mode: Mode) => mode === 'local' || mode === 'remote';
export const navigation = (page: Page, mode: Mode, name: string) => mode === 'phone'
  ? page.getByRole('tab', { name, exact: true })
  : page.locator(desktop(mode) ? '.app-sidebar' : '.desktop-sidebar').getByRole('button', { name, exact: true });

type Options = { dark: boolean; beforeOpen?(): Promise<void> };

async function web(page: Page, endpoint: string, options: Options) {
  await startWeb(page, cloudStorage(new MapCatalog()));
  await connectWebComputer(page, endpoint);
  await page.route('**/sync/ssh-profiles**', route => route.fulfill({ json: [profile] }));
  for (const [kind, directory] of Object.entries(libraries())) {
    await page.route('https://map.test/api/v1/' + kind + '**', route => {
      const request = route.request();
      const result = request.method() === 'GET' ? directory.list()
        : directory.put(request.url().split('/').pop()!, request.postDataJSON());
      return route.fulfill({ json: result });
    });
  }
  await options.beforeOpen?.();
  await page.goto('http://127.0.0.1:1493/web/', { waitUntil: 'domcontentloaded' });
}

type Args = { snapshot?: unknown; tree?: unknown;
  request: { operation: string; id: string; type?: string; change: ReplicaChange } };

export function commands(submissions: string[]) {
  const cloud = libraries(), maps = new MapCatalog();
  const kinds: Record<string, Library> = {
    cloud_note_directory: 'notes', cloud_board_directory: 'boards', cloud_workbook_directory: 'workbooks',
  };
  let nextThread = 0;
  const thread = { id: 'plan', name: '发布准备', preview: '', cwd: '', updatedAt: 1, turns: [] };
  return (command: string, { request, snapshot, tree }: Args) => {
    const directory = cloud[kinds[command]];
    if (directory) return request.operation === 'list' ? directory.list() : directory.put(request.id, request.change);
    if (command === 'cloud_lounge_ticket') return { ticket: 'fixture' };
    if (command === 'cloud_ssh_profiles') {
      expect(request.type).toBe('list');
      return [profile];
    }
    if (command === 'cloud_mind_map_limits') return {};
    if (command === 'cloud_mind_map_tree') return maps.putTree(tree);
    if (command === 'cloud_mind_map_files') return maps.list();
    if (command === 'cloud_mind_map') return maps.exchange(request as unknown as MapUpdate);
    if (command === 'codex_gui_connect') return [];
    if (command === 'codex_gui_account_selection') return { kind: 'account', id: 'fixture' };
    if (command === 'codex_gui_cli_status') return { version: '0.166.0' };
    if (command === 'codex_gui_queue_read') return { revision: 0, threads: {} };
    if (command === 'codex_gui_queue_save') return snapshot;
    if (command === 'codex_gui_model_settings') return { threadId: null, selection: null, revision: 0 };
    if (command !== 'codex_gui_request') return null;
    const { operation } = request;
    if (['send', 'steer', 'queueEnqueue'].includes(operation)) submissions.push(operation);
    if (operation === 'list') return { data: { data: [thread], nextCursor: null } };
    if (operation === 'start') return { data: { thread: { ...thread, id: 'document-' + ++nextThread } } };
    if (operation === 'read' || operation === 'resume') {
      const { threadId } = request as typeof request & { threadId: string };
      return { data: { thread: { ...thread, id: threadId } } };
    }
    if (operation === 'textPreview') return { data: { path: '/tmp/report.md', text: 'const value = 2;' } };
    if (operation === 'recoveryList') return { data: { batchId: '', candidates: [] } };
    if (operation === 'goals') return { data: { goals: [] } };
    if (operation === 'models') return { data: { data: [{ id: 'test', model: 'test', displayName: 'GPT-6',
      isDefault: true, defaultReasoningEffort: 'high',
      supportedReasoningEfforts: [{ reasoningEffort: 'high', description: '' }] }], nextCursor: null } };
    return { data: { data: [], nextCursor: null } };
  };
}

async function dashboard(page: Page, endpoint: string, submissions: string[], options: Options) {
  await page.route('**/src/remoteChat/sessionCipher.ts*', async route => {
    const response = await route.fetch();
    const body = (await response.text()).replace(/import \{ isDesktopApp \} from [^;]+;/,
      'const isDesktopApp = false;');
    return route.fulfill({ response, body });
  });
  await page.exposeFunction('referenceCommand', commands(submissions));
  await page.routeWebSocket('wss://fixture.test/**', () => {});
  await options.beforeOpen?.();
  await page.goto('/e2e/remote-gui-harness.html?ports&references&socket=' + encodeURIComponent(endpoint));
  await navigation(page, 'local', 'Agent Hub').click({ timeout: 45_000 });
}

export async function openDraft(page: Page, mode: Mode) {
  const input = page.locator(mode === 'local' ? '[role=textbox][contenteditable=true]:visible'
    : '.chat-composer textarea:visible').first();
  await expect(input).toBeEditable({ timeout: 35_000 });
  if (mode !== 'local') {
    await expect(page.locator('.chat-connection-status:visible')).toContainText(/P2P|Relay/, { timeout: 25_000 });
  }
  if (mode === 'phone') await page.getByRole('button', { name: '打开聊天列表' }).click();
  await page.getByText('发布准备', { exact: true }).filter({ visible: true }).first().click({ timeout: 20_000 });
  await expect(input).toBeEditable();
  return input;
}

export async function withChat(page: Page, mode: Mode, options: boolean | Options,
  exercise: (host: Page) => Promise<'sent' | void>) {
  const settings = typeof options === 'boolean' ? { dark: options } : options;
  const connection = await relay(page.context());
  const submissions: string[] = [];
  const host = mode === 'local' ? undefined : await page.context().newPage();
  try {
    if (host) {
      await host.route('**/src/remoteChat/sessionCipher.ts*', route => route.fulfill({
        contentType: 'application/javascript', body: 'export const desktopSessionCrypto = {};',
      }));
      await host.goto('/e2e/chat-harness.html?role=desktop&demo&device=computer-one&title=发布准备&blocked=true&socket='
        + encodeURIComponent(connection.endpoint));
      await expect(host.locator('#status')).toHaveText('registered');
      await page.bringToFront();
    }
    await preferences(page, settings.dark ? 18 : 14, settings.dark);
    const errors: Error[] = [];
    page.on('pageerror', error => { console.error(error.stack); errors.push(error); });
    if (desktop(mode)) await dashboard(page, connection.endpoint, submissions, settings);
    else await web(page, connection.endpoint, settings);
    if (mode === 'remote') {
      await page.locator('[role=textbox][contenteditable=true]:visible').first().fill('本地草稿');
      await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
      await page.getByRole('button', { name: '切换设备', exact: true }).click();
      await page.getByRole('region', { name: '设备列表' }).getByRole('button', { name: /Office PC/ }).click();
    }
    const sentByTest = await exercise(host ?? page);
    expect(errors).toEqual([]);
    if (sentByTest === 'sent') return;
    expect(submissions).toEqual([]);
    if (host) {
      const sent = await host.evaluate(() => window.chatTest.demoState().operations.filter(request =>
        ['send', 'steer', 'queueEnqueue'].includes(String(request.operation))));
      expect(sent).toEqual([]);
    }
  } finally {
    await host?.close();
    await connection.close();
  }
}
