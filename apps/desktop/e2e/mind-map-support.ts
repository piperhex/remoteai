import { expect, type Locator, type Page } from '@playwright/test';
import type { MapTopic, MapUpdate } from '../../../shared/mind-map/model';
import type { MapCatalog } from './mind-map-catalog';
import { installMapDownloadHost, invokeMapHost } from './mind-map-download-host';

export const captures = process.env.MIND_MAP_OUTPUT
  ? process.env.MIND_MAP_OUTPUT + '/' : '../../.codex-tmp/mindmap/verified/';
export const limitCaptures = process.env.MIND_MAP_OUTPUT ? captures + 'limits/' : '../../.codex-tmp/map-limits/';
export const editor = (page: Page) => page.frameLocator('iframe[title="思维导图"]');
export const mapEntry = (page: Page) => page.getByRole('button', { name: '思维导图', exact: true });
export async function swipeToEnd(page: Page, panel: Locator) {
  const area = (await panel.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  try {
    // End the swipe at rest. A tap during a fling stops scrolling instead of activating the close button.
    const point = (p: number) => [{ x: area.x + 65, y: area.y + area.height * p }];
    const remaining = () => panel.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop);
    expect(await remaining()).toBeGreaterThan(0);
    for (let step = 0; step < 7 && await remaining() > 2; step++) {
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(.85) });
      for (const p of [.73, .59, .44, .30, .15]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(p) });
      }
      await page.waitForTimeout(170);
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    }
    await expect.poll(remaining).toBeLessThanOrEqual(2);
  } finally {
    await session.detach();
  }
}

export async function screenshot(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.screenshot({ path: captures + name + '.png', animations: 'disabled' });
}

interface TestStorage { document: MapTopic | null; revision: number; catalog?: MapCatalog; offline?: boolean;
  signedOut?: boolean;
  boardDirectory?: (request: unknown) => unknown;
  workbookDirectory?: (request: unknown) => unknown;
  accountHost?: (command: string, args: unknown) => unknown;
  noteDirectory?: (request: unknown) => unknown;
}

export function cloudStorage(catalog?: MapCatalog): TestStorage {
  return { document: null, revision: 0, catalog };
}

async function attachmentSession(page: Page, peers: boolean) {
  await page.routeWebSocket('wss://map.test/device-switch', () => {});
  if (!peers) await page.routeWebSocket('wss://map.test/**', () => {});
  else await page.routeWebSocket('wss://map.test/lounge/socket', route => {
    route.onMessage(message => {
      const { type } = JSON.parse(String(message));
      if (type === 'authenticate') route.send(JSON.stringify({
        type: 'ready', user: { id: 'alice', account: 'alice@example.test' }, attachments: true,
      }));
      if (type === 'ping') route.send(JSON.stringify({ type: 'pong' }));
    });
  });
}

export async function startDesktop(page: Page, storage: ReturnType<typeof cloudStorage>,
  limits: () => unknown, peers = false) {
  await attachmentSession(page, peers);
  const downloads = await installMapDownloadHost(page);
  // Packaged desktop builds use Tauri packet commands for every type of peer attachment.
  const packetHost = peers ? (await import('./replica-crypto')).replicaCrypto() : undefined;
  await page.exposeFunction('mapInvoke', (command: string, args: { request?: MapUpdate; tree?: unknown }) => {
    const accountResult = storage.accountHost?.(command, args);
    if (accountResult !== undefined) return accountResult;
    if (packetHost && command.startsWith('remote_chat_crypto_')) return packetHost(command, args);
    if (packetHost && command === 'native_rtc_open') throw new Error('Fixture uses encrypted relay');
    if (command === 'get_cloud_auth_state') {
      if (storage.signedOut) return { enabled: true, authenticated: false };
      return { enabled: true, authenticated: true, userId: 'fixture', baseUrl: 'https://map.test' };
    }
    if (command === 'codex_gui_devices') return {
      currentDeviceId: 'this-computer', identity: { baseUrl: 'https://map.test', userId: 'fixture' },
      devices: [{ deviceId: 'office', name: 'Office PC', platform: 'windows', online: true }],
    };
    if (command === 'cloud_board_directory') return storage.boardDirectory?.(args.request);
    if (command === 'cloud_workbook_directory') return storage.workbookDirectory?.(args.request);
    if (command === 'cloud_note_directory') return storage.noteDirectory?.(args.request);
    if (command === 'cloud_mind_map_limits') return limits();
    if (command === 'cloud_mind_map_tree') return storage.catalog?.putTree(args.tree);
    if (command === 'cloud_mind_map_files') return storage.catalog?.list() ?? null;
    if (command === 'cloud_mind_map') {
      if (args.request?.fileId && storage.catalog) return storage.catalog.exchange(args.request);
      if (args.request?.document) {
        storage.document = args.request.document;
        storage.revision++;
      }
      return { ...storage, conflict: false, replicas: {} };
    }
    if (command === 'get_app_info') return { version: 'test', codexHome: 'C:/fixture' };
    if (command === 'cloud_lounge_ticket') return { ticket: 'fixture' };
    if (command === 'get_app_settings') return { language: 'zh', privacyMode: true };
    if (command === 'cloud_pull_totp') return { modifiedAt: null };
    if (command.startsWith('list_') || command === 'fetch_cloud_notifications' || command === 'fetch_cloud_faqs') {
      return [];
    }
    if (command.startsWith('plugin:event')) return 1;
    return null;
  });
  await page.addInitScript(invokeMapHost);
  await page.addInitScript((accountEvents) => {
    if (window.top !== window) return;
    const metadata = { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } };
    const callbacks = new Map<number, (event: { payload: unknown }) => void>();
    let nextId = 1;
    const invoke = (command: string, args?: { event?: string; handler?: number }, options?: unknown) => {
      if (command === 'plugin:event|listen' && args?.event) {
        const handler = callbacks.get(args.handler ?? 0);
        if (handler) window.addEventListener('fixture-' + args.event, event => {
          handler({ payload: (event as CustomEvent).detail });
        });
      }
      return Reflect.get(window, 'invokeMapHost')(command, args, options);
    };
    Object.assign(window, { isTauri: true, __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: { invoke: accountEvents ? invoke
        : (...args: unknown[]) => Reflect.get(window, 'invokeMapHost')(...args), metadata,
        transformCallback: (callback: (event: { payload: unknown }) => void) => {
          if (!accountEvents) return 1;
          callbacks.set(++nextId, callback);
          return nextId;
        }, unregisterCallback: (id: number) => callbacks.delete(id) } });
  }, Boolean(storage.accountHost));
  return downloads;
}

export async function startWeb(page: Page, storage = cloudStorage(), peers = false) {
  await page.addInitScript(() => {
    if (window.top !== window) return;
    localStorage.setItem('codex-switch.web.session.v1', JSON.stringify({ baseUrl: 'https://map.test',
      accessToken: 'fixture', refreshToken: 'fixture', email: 'alice@example.test' }));
  });
  await attachmentSession(page, peers);
  await page.route('https://map.test/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (storage.offline && (path === '/sync/mind-map' || path.startsWith('/api/v1/mind-maps'))) return route.abort();
    if (storage.catalog && path.startsWith('/api/v1/mind-maps')) {
      if (path === '/api/v1/mind-maps') {
        expect(route.request().method()).toBe('GET');
        return route.fulfill({ json: storage.catalog.list() });
      }
      expect(route.request().method()).toBe('PUT');
      if (path.endsWith('/tree')) {
        return route.fulfill({ json: storage.catalog.putTree(route.request().postDataJSON()) });
      }
      const input: MapUpdate = route.request().postDataJSON();
      expect(input.fileId).toBeUndefined();
      return route.fulfill({ json: storage.catalog.exchange({ ...input, fileId: path.split('/').pop() }) });
    }
    const responses: Record<string, unknown> = {
      '/auth/me': { id: 'alice', email: 'alice@example.test', role: 'user' }, '/devices': { devices: [] },
      '/devices/providers': { providers: [] }, '/sync/accounts/web-summary': { accounts: [] },
      '/lounge/ticket': { ticket: 'fixture' },
    };
    if (path !== '/sync/mind-map') return route.fulfill({ json: responses[path] || {} });
    const input: MapUpdate = route.request().postDataJSON();
    const changed = input.document && JSON.stringify(input.document) !== JSON.stringify(storage.document);
    const conflict = !!changed && input.revision !== storage.revision;
    if (changed && input.document && !conflict) {
      storage.document = input.document;
      storage.revision++;
    }
    await route.fulfill({ json: { ...storage, conflict, replicas: {} } });
  });
  return () => storage.document;
}

export async function preferences(page: Page, size: number, dark: boolean) {
  await page.route('https://fonts.googleapis.com/**', route => route.abort());
  await page.route('https://fonts.gstatic.com/**', route => route.abort());
  await page.addInitScript(({ size, dark }) => {
    if (window.top !== window) return;
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:global-font-size', String(size));
    localStorage.setItem('codex-switch:theme-mode', dark ? 'dark' : 'light');
    localStorage.setItem('codex-switch.web.language.v1', 'zh');
    localStorage.setItem('codex-switch.web.theme.v1', dark ? 'dark' : 'light');
  }, { size, dark });
}

type MapMode = 'local' | 'remote' | 'web' | 'phone';

export async function enterDiscovery(page: Page, mode: MapMode, web = 'http://127.0.0.1:1493/web/') {
  const desktop = mode === 'local' || mode === 'remote';
  await page.goto(desktop ? '/' : web, { waitUntil: 'domcontentloaded' });
  if (mode === 'remote') {
    await page.getByRole('button', { name: /^切换 GUI 账户：/ }).click();
    await page.getByRole('button', { name: '切换设备', exact: true }).click();
    await page.getByRole('region', { name: '设备列表' }).getByRole('button', { name: /Office PC/ }).click();
    await expect(page.getByRole('button', { name: '切换主机：Office PC', exact: true }))
      .toBeVisible({ timeout: 20_000 });
  }
  if (mode === 'phone') await page.getByRole('tab', { name: '发现', exact: true }).click();
  else await page.locator(desktop ? '.app-sidebar' : '.desktop-sidebar')
    .getByRole('button', { name: '发现', exact: true }).click();
}

export async function enterLibrary(page: Page, mode: MapMode) {
  await enterDiscovery(page, mode);
  await mapEntry(page).click();
  await waitForFiles(page);
  return editor(page);
}

export async function waitForFiles(page: Page) {
  await expect(page.locator('.mind-map-page[data-list-ready=true] .mind-map-add')).toBeVisible({ timeout: 20_000 });
}

export async function newFile(page: Page, name?: string) {
  const map = editor(page);
  await page.locator('.mind-map-add').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.locator('input')).toBeFocused();
  if (name) await dialog.locator('input').fill(name);
  await dialog.locator('.ant-btn-primary').click();
  await expect(map.locator('#sheets button').first()).toBeAttached({ timeout: 20_000 });
}

export async function openFirstMap(page: Page) {
  await waitForFiles(page);
  const first = page.locator('.mind-map-row').first();
  if (await first.count()) await first.click();
  else await newFile(page);
  await expect(editor(page).locator('#sheets button').first()).toBeAttached({ timeout: 20_000 });
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  return editor(page);
}

export async function enter(page: Page, mode: MapMode) {
  await enterLibrary(page, mode);
  return openFirstMap(page);
}

export async function logicSheet(page: Page) {
  const map = editor(page);
  await map.locator('[data-action=newSheet]').click();
  await map.locator('#menu [data-action=logic]').click();
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(4);
  await expect(map.locator('#sheets button')).toHaveCount(2);
}

export async function importLaunchPlan(page: Page) {
  const map = editor(page);
  await map.locator('[data-action=newSheet]').click();
  await map.locator('#menu [data-action=importOutline]').click();
  await map.locator('#modal textarea').fill([
    '新产品发布', '  确认目标', '    用户访谈', '    验收标准', '  拆解方案', '    交互原型', '    研发排期',
    '  联调测试', '    桌面与移动端', '    异常与恢复', '  上线复盘', '    发布说明', '    收集反馈',
  ].join('\n'));
  await map.locator('#modal .primary').click();
  await expect(map.locator('.rhs .me-tpc')).toHaveCount(12);
}

export async function pressAndHold(page: Page, target: Locator, menu = editor(page).locator('#menu')) {
  const bounds = (await target.boundingBox())!;
  const session = await page.context().newCDPSession(page);
  const point = { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
  try { await expect(menu).toBeVisible(); }
  finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.detach();
  }
}

export async function editTitle(page: Page, name: string) {
  const map = editor(page);
  await map.locator('#edit').click();
  await map.locator('#input-box').fill(name);
  await page.keyboard.press('Enter');
  await expect(map.locator('.me-tpc > .text').filter({ hasText: name })).toBeVisible();
}

export async function verifyDirection(page: Page, left: boolean) {
  const map = editor(page);
  const root = await map.locator('.me-root .me-tpc').evaluate(node => node.getBoundingClientRect().x);
  const points = await map.locator('.me-main .me-tpc').evaluateAll(items =>
    items.map(item => item.getBoundingClientRect().x));
  expect(points.length).toBeGreaterThan(0);
  expect(points.every(x => left ? x < root : x > root)).toBe(true);
}
