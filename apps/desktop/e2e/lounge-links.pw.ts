import { expect, test, type Locator, type Page } from '@playwright/test';
import { openLoungeAction } from './lounge-mobile-actions';
import { setupLounge } from './lounge-support';
import { cloudStorage, enterDiscovery, preferences, startDesktop } from './mind-map-support';

const github = 'https://github.com/ChristopherVR/ooxml?utm_source=chatgpt.com';
const docs = 'https://github.com/ChristopherVR/ooxml?a=1&a=2#readme';
const message = '参考：' + github + '，或查看[项目说明](' + docs + ')。';

// Exercise the actual dashboard and native navigation commands as well as the browser-rendered fixtures.
async function desktopVisits(page: Page) {
  const visits: string[] = [];
  await page.exposeFunction('recordLoungeVisit', (url: string) => visits.push(url));
  await page.evaluate(() => {
    const invoke = Reflect.get(window, 'mapInvoke');
    type BrowserArgs = { request?: { navigate?: boolean; visible?: boolean; url?: string } };
    Reflect.set(window, 'mapInvoke', async (command: string, args?: BrowserArgs) => {
      if (command === 'browser_inspector') return { open: false, mobile: false };
      if (command === 'browser_downloads') return [];
      if (command === 'provider_browser_sync' && args?.request?.navigate && args.request.visible) {
        await Reflect.get(window, 'recordLoungeVisit')(args.request.url);
      }
      return invoke(command, args);
    });
  });
  return visits;
}

for (const mode of ['local', 'remote'] as const) {
  test(`${mode}: the dashboard shares sidebar browser tabs and retains the selected host`, async ({ page }) => {
    const remote = mode === 'remote';
    await preferences(page, remote ? 18 : 14, remote);
    await startDesktop(page, cloudStorage(), () => ({}));
    const relay = await setupLounge(page, true);
    await enterDiscovery(page, mode);
    const visits = await desktopVisits(page);
    const sidebar = page.locator('.app-sidebar');
    await sidebar.getByRole('button', { name: '在线交流', exact: true }).click();
    await relay.ready();
    relay.push(message);
    const input = page.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('还没发出的草稿');
    const back = page.getByRole('button', { name: '返回聊天', exact: true });
    const tabs = page.locator('.pm-browser-tab:visible');
    for (const [name, url] of [[github, github], ['项目说明', docs]]) {
      await page.getByRole('link', { name, exact: true }).click();
      await expect.poll(() => visits).toContain(url);
      await expect(page.locator('.browser-main-page:visible').getByLabel('页面地址', { exact: true })).toHaveValue(url);
      await back.click();
      await expect(input).toHaveValue('还没发出的草稿');
    }
    await sidebar.getByRole('button', { name: '浏览器', exact: true }).click();
    await expect(tabs).toHaveCount(2);
    await expect(back).toHaveCount(0);
    expect(page.context().pages()).toHaveLength(1);
    if (remote) {
      await sidebar.getByRole('button', { name: 'Agent Hub', exact: true }).click();
      await expect(page.getByRole('button', { name: '切换主机：Office PC', exact: true })).toBeVisible();
    }
  });
}

async function backToChat(page: Page, mobile: boolean) {
  if (!mobile) return page.getByRole('button', { name: '返回聊天', exact: true }).click();
  const edge = (await page.locator('.browser-gesture-left:visible').boundingBox())!;
  await page.mouse.move(edge.x + 1, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move(edge.x + 95, edge.y + edge.height / 2, { steps: 5 });
  await page.mouse.up();
}

async function checkMessageMenu(page: Page, link: Locator, touch: boolean) {
  const bounds = (await link.boundingBox())!;
  const pointer = { pointerType: 'touch', button: 0, pointerId: 7, isPrimary: true,
    clientX: bounds.x + bounds.width / 2, clientY: bounds.y + bounds.height / 2 };
  if (touch) await link.dispatchEvent('pointerdown', pointer);
  else await link.click({ button: 'right' });
  const copy = page.getByRole('menuitem', { name: '复制', exact: true });
  await expect(copy).toBeVisible();
  if (touch) {
    await link.dispatchEvent('pointerup', pointer);
    await link.dispatchEvent('click', { detail: 1 });
  }
  await copy.click();
  await expect(copy).toBeHidden();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('copied-message'))).toBe(message);
  await page.evaluate(() => sessionStorage.removeItem('copied-message'));
  await expect(page.locator('.browser-main-page:visible')).toHaveCount(0);
}

async function checkBrowserHistory(page: Page, mode: string) {
  await page.getByRole('button', { name: '浏览器设置', exact: true }).click();
  await page.getByRole('button', { name: '历史记录', exact: true }).click();
  const panel = page.locator('.browser-data-modal:visible, .browser-data-page:visible');
  await expect(page.locator('.browser-bookmark-settings-popup')).toBeHidden();
  await panel.locator('.browser-data-tools input').fill(github);
  await expect(panel.locator('.browser-data-visit')).toHaveCount(1);
  await page.screenshot({ path: `../../.codex-tmp/lounge-links/${mode}-visits.png`, animations: 'disabled' });
  if (mode === 'mobile') await panel.locator('.ant-modal-close').click();
  else await page.getByRole('button', { name: '关闭 历史记录', exact: true }).click();
  await expect(panel).toHaveCount(0);
}

for (const mode of ['local', 'remote', 'web', 'mobile']) {
  const mobile = mode === 'mobile', web = mode === 'web' || mobile;
  const start = async (page: Page, dark = false) => {
    const relay = await setupLounge(page, web);
    await page.route('https://github.com/**', route => route.fulfill({ contentType: 'text/html; charset=utf-8',
      body: '<title>OOXML</title><h1>OOXML</h1><p>ChristopherVR / ooxml</p>' }));
    const desktop = `/e2e/lounge-harness.html?mode=${mode}${dark ? '&dark' : ''}`;
    await page.goto(web ? 'http://127.0.0.1:1486/web/' : desktop);
    await relay.ready();
    if (mobile) {
      await page.getByRole('tab', { name: '发现', exact: true }).click();
      await page.locator('.discovery-lounge').click();
    } else await page.getByRole('button', { name: '在线交流', exact: true }).click();
    await expect(page.locator('.adm-toast-main:visible')).toHaveCount(0);
    return relay;
  };

  test(`${mode}: web links open standalone tabs and return to the same chat and history`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    const screenshot = (state: string) => page.screenshot({
      path: `../../.codex-tmp/lounge-links/${mode}-${state}.png`, animations: 'disabled',
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'clipboard', { value: {
        writeText: async (value: string) => sessionStorage.setItem('copied-message', value),
      } });
    });
    const relay = await start(page);
    if (mobile) await page.getByRole('button', { name: '群聊', exact: true }).click();
    relay.push(message);
    const input = page.getByRole('textbox', { name: '消息', exact: true });
    await input.fill('还没发出的草稿');
    const link = page.getByRole('link', { name: github, exact: true });
    await expect(link).toHaveAttribute('href', github);
    await expect(page.getByRole('link', { name: '项目说明' })).toHaveAttribute('href', docs);
    await screenshot('chat');
    const browser = page.locator('.browser-main-page:visible');
    for (const touch of [false, true]) await checkMessageMenu(page, link, touch);
    await expect(page.locator('.lounge-copy-notice:visible')).toHaveCount(0);
    const opened = async (url: string, count: number) => {
      await expect(browser.getByLabel('页面地址', { exact: true })).toHaveValue(url);
      await expect(browser.locator('iframe[data-browser-frame]:visible')).toHaveAttribute('src', url);
      if (mobile) await expect(browser.locator('.browser-tab-count')).toHaveText(String(count));
      else await expect(page.locator('.pm-browser-tab:visible')).toHaveCount(count);
      expect(page.context().pages()).toHaveLength(1);
    };
    await link.click();
    await opened(github, 1);
    await screenshot('browser');
    await checkBrowserHistory(page, mode);
    await backToChat(page, mobile);
    await expect(input).toHaveValue('还没发出的草稿');
    await openLoungeAction(page, '历史记录');
    const history = page.locator(mobile ? '.lounge-history-screen' : '.lounge-desktop-history');
    const search = history.getByRole('textbox', { name: '搜索消息或账户' });
    await search.fill('项目说明');
    const labeled = history.getByRole('link', { name: '项目说明' });
    await expect(labeled).toBeVisible();
    await labeled.press('Enter');
    await opened(docs, 2);
    await expect(history).toBeHidden();
    await backToChat(page, mobile);
    await expect(search).toHaveValue('项目说明');
    await expect(labeled).toBeInViewport();
    await screenshot('history');
  });

  test(`${mode}: private links keep the chat unread in the background`, async ({ page }) => {
    await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 960, height: 800 });
    await page.addInitScript(() => {
      localStorage.setItem('codex-switch:global-font-size', '18');
      localStorage.setItem('codex-switch.web.theme.v1', 'dark');
    });
    const relay = await start(page, true);
    relay.private(message);
    await page.locator('.lounge-person, .lounge-chat-row-main')
      .and(page.getByRole('button', { name: '与 bob 私聊', exact: true })).filter({ visible: true }).click();
    const link = page.getByRole('link', { name: '项目说明' });
    await expect(link).toBeInViewport();
    const fits = await link.evaluate(node => node.parentElement!.scrollWidth <= node.parentElement!.clientWidth + 1);
    expect(fits).toBe(true);
    await page.screenshot({ path: `../../.codex-tmp/lounge-links/${mode}-private.png`, animations: 'disabled' });
    await link.click({ button: 'middle' });
    await expect(page.locator('.browser-main-page:visible').getByLabel('页面地址', { exact: true })).toHaveValue(docs);
    const incoming = relay.private('浏览时收到的消息');
    const received = (status: string) => relay.receipts.some(frame => frame.id === incoming && frame.status === status);
    await expect.poll(() => received('delivered')).toBe(true);
    expect(received('read')).toBe(false);
    await backToChat(page, mobile);
    await expect(page.getByText('浏览时收到的消息', { exact: true }).first()).toBeInViewport();
    await expect.poll(() => received('read')).toBe(true);
    expect(page.context().pages()).toHaveLength(1);
  });
}
