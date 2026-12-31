import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { RemoteFiles } from '../src/remoteChat/files';
import { mockHostedMappingServer } from './port-mapping-hosted-fixture';

declare global {
  interface Window {
    mappingPeerFixture: { starts: number; stops: number; ready(): void; disconnect?(): void };
    mappingHostFixture: RemoteFiles;
  }
}

const nav = (page: Page) => page.locator('.sidebar-tabs');
const hub = (page: Page) => page.getByRole('region', { name: '端口映射', exact: true });
const openHub = (page: Page) => nav(page).getByRole('button', { name: '端口映射', exact: true }).click();
const chooseStudio = (page: Page) => page.locator('.ant-select-dropdown:visible .ant-select-item-option')
  .filter({ hasText: 'Mac Studio' }).click();

test.beforeEach(async ({ page }) => {
  await page.route(/^https:\/\/fonts\./, route => route.abort());
  await page.addInitScript(() => {
    for (const [device, ports] of [['office', [3389, 8080, 5000]], ['studio', [8443]]] as const) {
      const scope = JSON.stringify(['https://fixture.test', 'owner', device]);
      localStorage.setItem('codex-port-forwarding:' + scope, JSON.stringify(ports.map((port, i) => ({
        id: 'entry-' + port, remoteHost: i === 0 ? '192.168.5.188' : '192.168.5.3', remotePort: port,
        localPort: port, protocol: i === 0 ? 'both' : 'tcp', updatedAt: 1792116626000 - i,
      }))));
    }
  });
  // Keep the production handshake, per-device session, mapping service and tunnel. Supply the peer's RPC replies.
  await page.route('**/remote/desktopChatConnection.ts*', route => route.fulfill({ contentType: 'application/javascript',
    body: `export function desktopChatConnection(identity, id, events) {
      const files = window.portForwardingFixture.client;
      const peer = window.mappingPeerFixture;
      return { start() {
        if (!peer) { queueMicrotask(events.ready); return; }
        peer.starts++; events.error('retrying'); peer.ready = events.ready;
        peer.disconnect = () => events.mode('offline');
      }, stop() { if (peer) peer.stops++; }, retryNow() {}, setBulkSupport() {},
        mappingStreams: { open: files.stream }, request: async (kind, body) => {
          if (kind === 'connect') return { protocolVersion: 1, approvals: [], portStreamsV1: true };
          if (body.operation === 'guiResourceOpen') return files.openResource(body.url);
          if (body.operation === 'guiResourceClose') return files.closeResource(body.id);
          if (body.operation === 'guiResourceLink') return files.link(body.id, body.request);
          throw Error('Unexpected fixture operation');
        } };
    }` }));
});

async function openControlledHub(page: Page, mode = 'local') {
  if (mode === 'hosted') await mockHostedMappingServer(page);
  await page.addInitScript(() => { window.mappingPeerFixture = { starts: 0, stops: 0, ready() {} }; });
  await page.setViewportSize({ width: mode === 'remote' ? 930 : 1400, height: 900 });
  await page.goto('/e2e/port-forwarding-harness.html?hub&mode=' + mode + (mode === 'remote' ? '&dark&font=18' : ''));
  await openHub(page);
  await page.evaluate(() => window.portMappingSyncFixture.release());
}

function activePorts(page: Page) {
  return page.evaluate(() => {
    const { openedPorts, openedUdpPorts, resources } = window.portForwardingFixture;
    return [[...openedPorts].sort(), [...openedUdpPorts], resources.size];
  });
}

test('a pending peer can recover, share a connection and release its last listener', async ({ page }) => {
  await openControlledHub(page);
  const first = hub(page).getByRole('article', { name: /127\.0\.0\.1:5000 →/ });
  const second = hub(page).getByRole('article', { name: /127\.0\.0\.1:8080 →/ });
  await first.getByRole('button', { name: /^启动映射/ }).click();
  await second.getByRole('button', { name: /^启动映射/ }).click();
  await first.getByRole('button', { name: /^停止映射/ }).click();
  await expect(first.getByRole('status')).toHaveText('已停止');
  expect(await page.evaluate(() => window.mappingPeerFixture.starts)).toBe(1);
  expect(await page.evaluate(() => window.mappingPeerFixture.stops)).toBe(0);
  await page.evaluate(() => window.mappingPeerFixture.ready());
  await expect(second.getByRole('status')).toHaveText('映射中');
  expect(await page.evaluate(() => [...window.portForwardingFixture.openedPorts])).toEqual([8080]);
  expect(await page.evaluate(() => window.portForwardingFixture.targetUrls)).toEqual(['http://192.168.5.3:8080']);
  await second.getByRole('button', { name: /^停止映射/ }).click();
  await expect.poll(() => page.evaluate(() => window.mappingPeerFixture.stops)).toBe(1);
  expect(await page.evaluate(() => window.portForwardingFixture.openedPorts.size)).toBe(0);
});

for (const mode of ['local', 'remote', 'hosted']) {
  test(`${mode} reconnects on the same peer and cancels a stopped retry`, async ({ page }, info) => {
    await openControlledHub(page, mode);
    const combined = hub(page).getByRole('article', { name: /127\.0\.0\.1:3389 →/ });
    const cancel = hub(page).getByRole('article', { name: /127\.0\.0\.1:5000 →/ });
    const idle = hub(page).getByRole('article', { name: /127\.0\.0\.1:8080 →/ });
    const ports = () => activePorts(page);
    for (const row of [combined, cancel]) await row.getByRole('button', { name: /^启动映射/ }).click();
    await page.evaluate(() => window.mappingPeerFixture.ready());
    await expect(combined.getByRole('status')).toHaveText('映射中');
    await expect(cancel.getByRole('status')).toHaveText('映射中');
    expect(await ports()).toEqual([[3389, 5000], [3389], 2]);
    await page.evaluate(() => window.mappingPeerFixture.disconnect!());
    for (const row of [combined, cancel]) await expect(row.getByRole('status')).toHaveText('正在重试');
    await expect.poll(ports).toEqual([[], [], 0]);
    const address = combined.getByRole('button', { name: '127.0.0.1:3389', exact: true });
    await expect(address).toBeDisabled();
    await cancel.getByRole('button', { name: /^停止映射/ }).click();
    await expect(cancel.getByRole('status')).toHaveText('已停止');
    await hub(page).getByRole('heading', { name: '端口映射' }).hover();
    await expect(page.locator('.ant-tooltip:visible')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(mode + '-retrying.png'), animations: 'disabled' });
    await nav(page).getByRole('button', { name: 'Agent Hub' }).click();
    await page.evaluate(() => window.mappingPeerFixture.ready());
    await expect.poll(ports).toEqual([[3389], [3389], 1]);
    await openHub(page);
    await expect(combined.getByRole('status')).toHaveText('映射中');
    await expect(address).toBeEnabled();
    for (const row of [cancel, idle]) await expect(row.getByRole('status')).toHaveText('已停止');
    expect(await page.evaluate(() => window.portForwardingFixture.targetUrls)).toHaveLength(3);
    expect(await page.evaluate(() => [window.mappingPeerFixture.starts, window.mappingPeerFixture.stops]))
      .toEqual([1, 0]);
    await page.screenshot({ path: info.outputPath(mode + '-recovered.png'), animations: 'disabled' });
    await page.evaluate(() => window.mappingPeerFixture.disconnect!());
    await expect(combined.getByRole('status')).toHaveText('正在重试');
    await combined.getByRole('button', { name: /^停止映射/ }).click();
    await expect.poll(() => page.evaluate(() => window.mappingPeerFixture.stops)).toBe(1);
    await page.evaluate(() => window.mappingPeerFixture.ready());
    await expect(combined.getByRole('status')).toHaveText('已停止');
    expect(await ports()).toEqual([[], [], 0]);
  });
}

test('keeps retrying after a long disconnection without repeatedly opening remote resources', async ({ page }) => {
  await page.clock.install();
  await openControlledHub(page);
  const row = hub(page).getByRole('article', { name: /127\.0\.0\.1:5000 →/ });
  await row.getByRole('button', { name: /^启动映射/ }).click();
  await page.evaluate(() => window.mappingPeerFixture.ready());
  await expect(row.getByRole('status')).toHaveText('映射中');
  await page.evaluate(() => window.mappingPeerFixture.disconnect!());
  await expect.poll(() => activePorts(page)).toEqual([[], [], 0]);
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.clock.fastForward(30_000);
    await page.clock.fastForward(5_000);
    await expect(row.getByRole('status')).toHaveText('正在重试');
  }
  expect(await page.evaluate(() => window.portForwardingFixture.targetUrls)).toHaveLength(1);
  expect(await page.evaluate(() => window.mappingPeerFixture.stops)).toBe(0);
  await page.evaluate(() => window.mappingPeerFixture.ready());
  await expect(row.getByRole('status')).toHaveText('映射中');
  expect(await activePorts(page)).toEqual([[5000], [], 1]);
  expect(await page.evaluate(() => window.portForwardingFixture.targetUrls)).toHaveLength(2);
});

test('releases UDP when TCP is occupied during recovery and restores both once the port is free',
  async ({ page }, info) => {
    await openControlledHub(page);
    const row = hub(page).getByRole('article', { name: /127\.0\.0\.1:3389 →/ });
    await row.getByRole('button', { name: /^启动映射/ }).click();
    await page.evaluate(() => window.mappingPeerFixture.ready());
    await expect(row.getByRole('status')).toHaveText('映射中');
    await page.evaluate(() => window.mappingPeerFixture.disconnect!());
    await expect.poll(() => page.evaluate(() => window.portForwardingFixture.resources.size)).toBe(0);
    await page.evaluate(() => {
      window.portForwardingFixture.openedPorts.add(3389);
      window.mappingPeerFixture.ready();
    });
    await expect(row.getByRole('alert')).toContainText('本地端口已被占用');
    await expect(row.getByRole('status')).toHaveText('正在重试');
    expect(await page.evaluate(() => window.portForwardingFixture.openedUdpPorts.size)).toBe(0);
    await hub(page).getByRole('heading', { name: '端口映射' }).hover();
    await expect(page.locator('.ant-tooltip:visible')).toHaveCount(0);
    await page.screenshot({ path: info.outputPath('local-port-busy.png'), animations: 'disabled' });
    await page.evaluate(() => window.portForwardingFixture.openedPorts.delete(3389));
    await expect(row.getByRole('status')).toHaveText('映射中', { timeout: 10_000 });
    await expect(row.getByRole('alert')).toHaveCount(0);
    expect(await activePorts(page)).toEqual([[3389], [3389], 1]);
    await row.getByRole('button', { name: /^停止映射/ }).click();
    await expect(row.getByRole('status')).toHaveText('已停止');
  });

for (const remote of [false, true]) {
  test(`local mappings in ${remote ? 'remote' : 'local'} desktop mode show only live unique consumers`, async ({ page }, info) => {
    await page.setViewportSize(remote ? { width: 930, height: 860 } : { width: 1400, height: 900 });
    await page.addInitScript(() => {
      const scope = JSON.stringify(['https://fixture.test', 'owner', 'local']);
      localStorage.setItem('codex-port-forwarding:' + scope, JSON.stringify([
        { id: 'design', remotePort: 3000, localPort: 8080, localDomain: 'design.localhost',
          linkProtocol: 'https', updatedAt: 1792116626000 },
        { id: 'other', remoteHost: '::1', remotePort: 3000, localPort: 15000,
          linkProtocol: 'https', updatedAt: 1792116625000 },
      ]));
      localStorage.setItem('codex-port-mapping-aliases:' + scope, JSON.stringify({ design: '设计预览' }));
      window.mappingPeerFixture = { starts: 0, stops: 0, ready() {} };
    });
    await page.goto('/e2e/port-forwarding-harness.html?hub&own' + (remote ? '&mode=remote&dark&font=18' : ''));
    await openHub(page);
    await page.evaluate(() => window.portMappingSyncFixture.release());
    const first = hub(page).getByRole('region').first();
    await expect(first).toHaveAccessibleName('Design PC');
    await expect(first.getByText('当前电脑')).toBeVisible();
    await expect(first.getByRole('button', { name: /^(启动|停止)映射/ })).toHaveCount(0);
    await expect(hub(page).getByRole('region', { name: 'Office PC' }).getByText(/被映射数/)).toHaveCount(0);
    const row = first.getByRole('article', { name: /^design\.localhost/ });
    const actions = row.locator('footer').getByRole('button');
    await expect(actions).toHaveCount(3);
    await expect(actions.nth(0)).toHaveAccessibleName(/^删除映射/);
    await expect(actions.nth(1)).toHaveAccessibleName(/^编辑映射/);
    await expect(actions.nth(1).locator('svg.lucide-square-pen')).toBeVisible();
    await expect(actions.nth(2)).toHaveAccessibleName(/^复制本地地址/);
    await expect(row.getByText(/编辑时间/)).toHaveCount(0);
    await row.getByRole('button', { name: '被映射数 0' }).focus();
    await expect(page.getByRole('tooltip')).toHaveText('暂无设备正在使用这条映射');
    await page.evaluate(async () => {
      for (const [owner, deviceId, name] of [['office-1', 'office', 'Office PC'], ['office-2', 'office', 'Office PC'],
        ['studio-1', 'studio', 'Mac Studio']]) {
        const id = await window.mappingHostFixture.request({ operation: 'guiResourceOpen', url: 'http://127.0.0.1:3000' }, owner);
        await window.mappingHostFixture.request({ operation: 'guiResourceMappingActive', id, mappingId: 'design',
          consumer: { deviceId, name } }, owner);
      }
    });
    const badge = row.getByRole('button', { name: '被映射数 2' });
    await badge.hover();
    await expect(page.getByRole('tooltip').getByText('Mac Studio')).toBeVisible();
    await expect(page.getByRole('tooltip').getByText('Office PC')).toBeVisible();
    await expect(first.getByRole('article').nth(1)).toContainText('被映射数 0');
    await expect(page.locator('.ant-tooltip:visible')).not.toHaveClass(/-appear|-enter/);
    const prefix = remote ? 'pc-remote-dark-narrow' : 'pc-local-light-wide';
    await page.screenshot({ path: info.outputPath(prefix + '-local-consumers.png'), animations: 'disabled' });
    await page.evaluate(() => window.mappingHostFixture.release('office-1'));
    await expect(badge).toBeVisible();
    await page.evaluate(() => window.mappingHostFixture.release('office-2'));
    await expect(row).toContainText('被映射数 1');
    await page.evaluate(() => window.mappingHostFixture.release());
    await expect(row).toContainText('被映射数 0');
    await expect.poll(() => page.evaluate(() => window.portForwardingFixture.browserRoutes)).toEqual([
      { domain: 'design.localhost', port: 8080, target: '127.0.0.1:3000' }]);
    const domain = row.getByRole('button', { name: 'design.localhost:8080', exact: true });
    const address = first.getByRole('button', { name: '127.0.0.1:15000', exact: true });
    const menu = page.getByRole('menu');
    const preview = menu.getByRole('menuitem', { name: '在 Remote AI 中预览' });
    const browser = menu.getByRole('menuitem', { name: '在浏览器中打开' });
    await expect(domain.locator('code')).toHaveCSS('text-decoration-line', 'underline');
    await expect(address.locator('code')).toHaveCSS('text-decoration-line', 'underline');
    await address.click();
    await expect(preview).toBeEnabled();
    await expect(browser).toBeEnabled();
    await expect(page.locator('.ant-dropdown:visible')).not.toHaveClass(/-appear|-enter/);
    await page.screenshot({ path: info.outputPath(prefix + '-local-address-menu.png'), animations: 'disabled' });
    await browser.click();
    await expect.poll(() => page.evaluate(() => window.portForwardingFixture.browserUrls))
      .toEqual(['https://[::1]:3000']);
    await address.click();
    await preview.click();
    await expect(page.getByLabel('页面地址', { exact: true })).toHaveValue(/^https:\/\/\[::1\]:3000/);
    await openHub(page);
    await domain.click();
    await expect(browser).toHaveCount(0);
    await expect(page.locator('.ant-dropdown:visible')).not.toHaveClass(/-appear|-enter/);
    await page.screenshot({ path: info.outputPath(prefix + '-local-domain-menu.png'), animations: 'disabled' });
    await preview.click();
    await expect(page.getByLabel('页面地址', { exact: true })).toHaveValue(/^https:\/\/design\.localhost:8080/);
    expect(await page.evaluate(() => [window.mappingPeerFixture.starts, window.portForwardingFixture.openedPorts.size]))
      .toEqual([0, 0]);
  });

  test(`desktop ${remote ? 'remote dark narrow' : 'local light wide'} sidebar manages mappings`, async ({ page }, info) => {
    await page.setViewportSize(remote ? { width: 930, height: 860 } : { width: 1400, height: 900 });
    await page.goto('/e2e/port-forwarding-harness.html?hub' + (remote ? '&mode=remote&dark&font=18' : ''), {
      waitUntil: 'domcontentloaded',
    });
    await openHub(page);
    await page.evaluate(() => window.portMappingSyncFixture.release());
    const screen = hub(page);
    const row = screen.getByRole('article', { name: /127\.0\.0\.1:5000 →/ });
    await expect(row.getByText('未命名', { exact: true })).toBeVisible();
    const forwarded = row.getByRole('button', { name: '127.0.0.1:5000', exact: true });
    await expect(forwarded).toBeDisabled();
    await expect(forwarded.locator('code')).toHaveCSS('text-decoration-line', 'none');
    const start = row.getByRole('button', { name: /^启动映射/ });
    await expect(row.locator('footer').getByRole('button').last()).toHaveAccessibleName(/^启动映射/);
    const playIcon = start.locator('svg.lucide-play');
    await expect(playIcon).toBeVisible();
    if (remote) await expect(playIcon).toHaveCSS('color', 'rgb(110, 200, 154)');
    await start.click();
    await expect(row.getByRole('status')).toHaveText('映射中');
    await expect(forwarded.locator('code')).toHaveCSS('text-decoration-line', 'underline');
    const stopIcon = row.getByRole('button', { name: /^停止映射/ }).locator('svg.lucide-square');
    await expect(stopIcon).toBeVisible();
    if (remote) await expect(stopIcon).toHaveCSS('color', 'rgb(238, 119, 126)');
    await expect(screen.getByRole('article')).toHaveCount(4);
    await screen.getByRole('heading', { name: '端口映射' }).hover();
    const prefix = remote ? 'pc-remote-dark-narrow' : 'pc-local-light-wide';
    await page.screenshot({ path: info.outputPath(prefix + '-list.png'), animations: 'disabled' });
    const office = screen.getByRole('region', { name: 'Office PC', exact: true });
    const toggle = office.getByRole('button', { name: 'Office PC', exact: true });
    const studio = screen.getByRole('region', { name: 'Mac Studio', exact: true });
    const main = page.locator('main');
    const mainBox = (await main.boundingBox())!;
    const contentWidth = await main.evaluate(element => element.clientWidth);
    const deviceBox = (await office.boundingBox())!;
    const toolbarBox = (await screen.getByRole('heading', { name: /当前映射/ }).locator('..').boundingBox())!;
    expect(deviceBox.x - mainBox.x).toBe(8);
    expect(mainBox.x + contentWidth - deviceBox.x - deviceBox.width).toBe(8);
    expect(deviceBox.y - toolbarBox.y - toolbarBox.height).toBe(8);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(office.getByRole('article')).toHaveCount(0);
    await expect(studio.getByRole('article')).toHaveCount(1);
    await page.screenshot({ path: info.outputPath(prefix + '-collapsed.png'), animations: 'disabled' });
    await toggle.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(row.getByRole('status')).toHaveText('映射中');
    await screen.getByRole('button', { name: '新建映射' }).click();
    const dialog = page.getByRole('dialog');
    const tcp = dialog.getByRole('radio', { name: 'TCP', exact: true });
    await expect(tcp).toBeChecked();
    await expect(dialog.getByText('链接协议', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'HTTP', exact: true })).toBeChecked();
    expect(await tcp.evaluate(input => parseFloat(getComputedStyle(input.closest('label')!).fontSize)))
      .toBeGreaterThanOrEqual(12);
    await dialog.locator('.ant-select-selector').click();
    await chooseStudio(page);
    await dialog.getByText('HTTPS', { exact: true }).click();
    await expect(dialog.getByRole('radio', { name: 'HTTPS', exact: true })).toBeChecked();
    const alias = dialog.getByRole('textbox', { name: '别名', exact: true });
    await alias.fill('Studio API');
    await dialog.getByRole('spinbutton', { name: '远程端口' }).fill('5000');
    await dialog.getByRole('textbox', { name: '自定义域名' }).fill('studio.localhost');
    await page.screenshot({ path: info.outputPath(prefix + '-create.png'), animations: 'disabled' });
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('这个本地端口已用于其他映射');
    await dialog.getByRole('spinbutton', { name: '本地端口' }).fill('15000');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    const saved = screen.getByRole('article', { name: /studio\.localhost:15000 →/ });
    await expect(saved.getByText('Studio API', { exact: true })).toBeVisible();
    await expect(saved.getByRole('status')).toHaveText('已停止');
    await saved.getByRole('button', { name: /^启动映射/ }).click();
    const address = saved.getByRole('button', { name: 'studio.localhost:15000', exact: true });
    await address.click();
    await expect(page.getByRole('menuitem', { name: '在 Remote AI 中预览' })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: '在浏览器中打开' })).toHaveCount(0);
    await expect(page.locator('.ant-dropdown:visible')).not.toHaveClass(/-appear|-enter/);
    await page.screenshot({ path: info.outputPath(prefix + '-custom-domain-menu.png'), animations: 'disabled' });
    await address.click();
    await saved.getByRole('button', { name: /^编辑映射/ }).click();
    await expect(alias).toHaveValue('Studio API');
    await expect(dialog.getByRole('radio', { name: 'HTTPS', exact: true })).toBeChecked();
    await alias.fill('Studio Web');
    const domain = dialog.getByRole('textbox', { name: '自定义域名' });
    await expect(domain).toHaveValue('studio.localhost');
    await expect(domain).toHaveCSS('user-select', 'text');
    const preview = dialog.getByText('studio.localhost:15000', { exact: true });
    await expect(preview).toHaveCSS('cursor', 'default');
    await expect(preview).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await preview.dblclick();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');
    await page.screenshot({ path: info.outputPath(prefix + '-edit.png'), animations: 'disabled' });
    await dialog.getByRole('textbox', { name: '目标 IP' }).fill('192.168.5.4');
    await dialog.getByRole('button', { name: '保存', exact: true }).click();
    await expect(saved).toContainText('192.168.5.4:5000');
    await expect(saved.getByText('Studio Web', { exact: true })).toBeVisible();
    await nav(page).getByRole('button', { name: 'Agent Hub' }).click();
    if (remote) {
      await page.locator('main').getByRole('button', { name: '端口映射', exact: true }).click();
      const same = dialog.getByRole('article', { name: /127\.0\.0\.1:5000 →/ });
      await expect(same.getByRole('status')).toHaveText('映射中');
      await same.getByRole('button', { name: /^停止映射/ }).click();
      await page.keyboard.press('Escape');
    }
    await openHub(page);
    await expect(row.getByRole('status')).toHaveText(remote ? '已停止' : '映射中');
    if (!remote) await row.getByRole('button', { name: /^停止映射/ }).click();
    await screen.getByRole('combobox', { name: '选择电脑' }).press('ArrowDown');
    await chooseStudio(page);
    await expect(screen.getByRole('article')).toHaveCount(2);
    const remove = saved.getByRole('button', { name: /^删除映射/ });
    await remove.click();
    const confirm = page.locator('.ant-popconfirm:visible');
    await expect(confirm).toContainText('studio.localhost:15000 → 192.168.5.4:5000');
    await expect(confirm).not.toHaveClass(/-appear|-enter/);
    await page.screenshot({ path: info.outputPath(prefix + '-delete-confirm.png'), animations: 'disabled' });
    await confirm.getByRole('button', { name: '取消', exact: true }).click();
    await expect(saved.getByRole('status')).toHaveText('映射中');
    await remove.click();
    await confirm.getByRole('button', { name: '删除映射', exact: true }).click();
    await expect(saved).toHaveCount(0);
  });
}
