import { expect, test, type Page } from '@playwright/test';
import { button, chooseComputer, dialog, open, panel, referenceMessage, shot } from './webhooks-ui';
import { demoKey, HookFixture, local, remote, start, type Mode } from './webhooks-fixture';
import { chooseProject, projectSelect } from './webhooks-forwarding';

const modes: Mode[] = ['local', 'remote', 'web'];
async function create(page: Page, mode: Mode, fixture: HookFixture) {
  const root = panel(page);
  await button(root, '创建 Webhook').click();
  await expect(dialog(page)).toContainText('由调用方指定');
  await chooseComputer(page, mode === 'web' ? 'Office PC' : 'Studio PC');
  await expect(dialog(page)).toContainText(mode === 'web' ? 'Office PC' : 'Studio PC');
  const name = dialog(page).getByRole('textbox');
  await name.fill('Dot');
  await expect(name).toHaveCSS('font-size', mode === 'web' ? '14px' : '12px');
  await expect(name).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(dialog(page).locator('strong').first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, mode + '-create');
  await button(dialog(page), '创建 Webhook').click();
  await expect(dialog(page)).toContainText(demoKey);
  await expect(dialog(page)).toContainText('https://map.test/api/v1/webhooks/' + fixture.hooks[0].id);
  await button(dialog(page), '复制密钥').click();
  await expect(button(dialog(page), '已复制')).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(demoKey);
  await shot(page, mode + '-key');
  await button(dialog(page), '我已保存').click();
  await expect(page.getByText(demoKey)).toHaveCount(0);
  await expect(root.locator('pre')).toContainText('Authorization: Bearer $WEBHOOK_KEY');
  await expect(root.locator('pre')).not.toContainText(demoKey);
  await shot(page, mode + '-guide');
}

async function review(page: Page, mode: Mode, fixture: HookFixture) {
  const root = panel(page);
  fixture.receive(3);
  await button(root, '刷新').click();
  await root.getByRole('button', { name: /^收件箱/ }).click();
  await root.getByRole('button', { name: /PR #42/ }).click();
  await expect(root.getByRole('article')).toContainText('网络超时');
  expect(fixture.requests.some(input => input.action.startsWith('forward'))).toBe(false);
  await shot(page, mode + '-inbox');
  await button(root, '追加到对话').click();
  if (mode !== 'web') await chooseComputer(page, 'Office PC');
  await expect(button(dialog(page), '引用到草稿')).toBeDisabled();
  await dialog(page).getByPlaceholder('搜索对话').fill('合并');
  await dialog(page).getByText('改进合并请求的检查流程').click();
  await expect(button(dialog(page), '引用到草稿')).toBeEnabled();
  await shot(page, mode + '-append');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await root.getByText('代码评审 · PR #43', { exact: true }).click();
  await button(root, '新建对话').click();
  if (mode !== 'web') await chooseComputer(page, 'Office PC');
  await chooseProject(page, '代码评审');
  await button(dialog(page), '引用到草稿').hover();
  await shot(page, mode + '-new');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  expect(fixture.requests.some(input => input.action.startsWith('forward'))).toBe(false);
  await button(root, '标记为已处理').click();
  await expect(button(root, '恢复待处理')).toBeEnabled();
  await shot(page, mode + '-handled');
  // Old clients may have already sent an inbox message. Its conversation link remains readable.
  fixture.messages[0].threadId = 'thread-2';
  fixture.messages[0].forwardDeviceId = remote;
  fixture.messages[0].handled = true;
  await button(root, '刷新').click();
}

for (const mode of modes) {
  test(mode + ' configures one key, reviews a delivery and explicitly routes it', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const fixture = new HookFixture();
    await open(page, mode, fixture);
    await create(page, mode, fixture);
    await review(page, mode, fixture);
    const root = panel(page);
    await button(root, '管理 Webhook').click();
    await button(root, '停用').click();
    await expect(button(root, '启用')).toBeEnabled();
    await button(root, '启用').click();
    await expect(button(root, '停用')).toBeEnabled();
    await button(root, '重置密钥').click();
    await button(dialog(page), '重置密钥').click();
    await expect(dialog(page)).toContainText('whk_rotated');
    await button(dialog(page), '我已保存').click();
    await button(root, '删除').click();
    await dialog(page).getByRole('button', { name: /^删\s*除$/ }).click();
    await expect(root.getByText('暂无 Webhook')).toBeVisible();
    expect(fixture.messages).toHaveLength(3);
    expect(fixture.requests.find(input => input.action === 'create'))
      .toMatchObject({ deviceId: mode === 'web' ? remote : local });
    await root.getByRole('button', { name: /^收件箱/ }).click();
    await root.getByRole('button', { name: /PR #42/ }).click();
    await button(root, '查看对话').click();
    await expect(root).toHaveCount(0);
    await expect(page.locator(mode === 'web' ? '.chat-page' : '.app-sidebar')).toBeVisible();
  });
}

for (const mode of modes) for (const dark of [false, true]) {
  const variant = mode + (dark ? '-dark-20' : '-light-14');
  test(variant + ' copies only the public gateway for Dot, keeping management on the signed-in server',
    async ({ page, context }) => {
      await context.grantPermissions(['clipboard-read', 'clipboard-write']);
      const fixture = new HookFixture();
      fixture.publicBaseUrl = 'https://hooks.example.org/relay/';
      const unexpected: string[] = [];
      await page.route('https://hooks.example.org/**', async route => {
        unexpected.push(route.request().method());
        await route.abort();
      });
      await open(page, mode, fixture, dark ? 20 : 14, dark);
      if (dark) await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 750 });
      const root = panel(page);
      await button(root, '创建 Webhook').click();
      await dialog(page).getByRole('textbox').fill('Dot');
      await button(dialog(page), '创建 Webhook').click();
      await expect(dialog(page)).toContainText(demoKey);
      const address = fixture.publicBaseUrl + 'api/v1/webhooks/' + fixture.hooks[0].id;
      await expect(dialog(page)).toContainText(address);
      await button(dialog(page), '复制地址').click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(address);
      await shot(page, variant + '-public-key');
      await button(dialog(page), '我已保存').click();
      await expect(root.locator('pre')).toContainText(address);
      await expect(root).not.toContainText('map.test');
      await shot(page, variant + '-public-guide');
      await button(root, '重置密钥').click();
      await button(dialog(page), '重置密钥').click();
      await expect(dialog(page)).toContainText('whk_rotated');
      await expect(dialog(page)).toContainText(address);
      await shot(page, variant + '-public-rotate');
      await button(dialog(page), '我已保存').click();
      fixture.publicBaseUrl = null;
      await button(root, '刷新').click();
      await expect(root.getByText('暂不可用', { exact: true })).toBeVisible();
      await expect(button(root, '复制地址')).toHaveCount(0);
      await expect(button(root, '复制全部示例')).toHaveCount(0);
      await expect(root.locator('pre')).toHaveCount(0);
      await expect(button(root, '停用')).toBeEnabled();
      await shot(page, variant + '-public-unavailable');
      expect(unexpected).toEqual([]);
    });
}

test('incoming reviews notify the PC without changing the Agent Hub computer or sending a prompt', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(local);
  fixture.receive();
  await start(page, 'remote', fixture);
  const receive = () => page.evaluate(detail => {
    window.dispatchEvent(new CustomEvent('fixture-webhook-message', { detail }));
  }, local);
  await receive();
  await expect(page.getByText('收到一条 Webhook 消息')).toBeVisible();
  await expect(page.getByText('代码评审 · PR #42')).toHaveCount(0);
  await button(page, '查看收件箱').hover();
  await shot(page, 'local-alert');
  await button(page, '查看收件箱').click();
  const root = panel(page);
  await root.getByRole('button', { name: /PR #42/ }).click();
  await expect(root.getByRole('article')).toContainText('PR #42');
  await expect(root.getByRole('article')).toContainText('Studio PC');
  fixture.messages.unshift({ ...fixture.messages[0], id: remote, title: 'New review' });
  await receive();
  await expect(root.getByText('New review')).toBeVisible();
  await expect(root.getByRole('article')).toContainText('PR #42');
  expect(fixture.requests.some(input => input.action.startsWith('forward'))).toBe(false);
  await button(page.locator('.app-sidebar'), 'Agent Hub').click();
  await expect(button(page, '切换主机：Office PC')).toBeVisible();
});

test('a previous server is explained and a failed read keeps the selected reference', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(local);
  fixture.receive();
  fixture.status = 404;
  await open(page, 'local', fixture);
  const root = panel(page);
  await expect(root.getByRole('alert')).toContainText('此服务器尚不支持 Webhook');
  await shot(page, 'local-upgrade');
  fixture.status = 200;
  await button(root, '刷新').click();
  await root.getByRole('button', { name: /PR #42/ }).click();
  await button(root, '新建对话').click();
  fixture.status = 503;
  const before = fixture.requests.length;
  await button(dialog(page), '引用到草稿').click();
  await expect(dialog(page).getByRole('alert')).toBeVisible();
  await expect(dialog(page)).toContainText(fixture.messages[0].title);
  await shot(page, 'local-read-failed');
  expect(fixture.requests.slice(before).filter(input => input.action === 'open')).toHaveLength(0);
  expect(fixture.messages[0].handled).toBe(false);
  fixture.status = 200;
  await referenceMessage(page, fixture);
});

test('a shared inbox stays readable after the conversation host goes offline', async ({ page }) => {
  const fixture = new HookFixture();
  await open(page, 'local', fixture);
  const root = panel(page);
  await expect(button(root, '创建 Webhook')).toBeVisible();
  await shot(page, 'local-empty');
  fixture.create(remote);
  fixture.receive();
  fixture.inactive.add(remote);
  await button(root, '刷新').click();
  await root.getByRole('button', { name: /PR #42/ }).click();
  await expect(root.getByRole('article')).toContainText('网络超时');
  await expect(button(root, '新建对话')).toBeEnabled();
  await button(root, '追加到对话').click();
  await expect(dialog(page)).toContainText('这台电脑暂不可用');
  await expect(button(dialog(page), '引用到草稿')).toBeDisabled();
  await chooseComputer(page, 'Studio PC');
  await expect(dialog(page).getByText('更新使用指南')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(root.locator('header')).toContainText('所有电脑共享');
  await expect(root.locator('header')).not.toContainText('Office PC');
  await expect(root.locator('header')).not.toContainText('Studio PC');
  await button(root, '删除').click();
  await dialog(page).getByRole('button', { name: /^删\s*除$/ }).click();
  await expect(root.getByText('还没有收到消息')).toBeVisible();
  expect(fixture.hooks).toHaveLength(1);
});

test('an unconfirmed send cannot be moved to a different computer', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(local, 'Dot', 'C:\\Code\\remoteai');
  fixture.receive();
  fixture.messages[0].forwardDeviceId = remote;
  await open(page, 'local', fixture);
  await button(panel(page), '追加到对话').click();
  const modal = dialog(page);
  await expect(modal.getByRole('combobox', { name: '执行电脑' })).toBeDisabled();
  await expect(modal).toContainText('Office PC');
  await expect(modal).not.toContainText('C:\\Code\\remoteai');
  await expect(modal.getByRole('alert')).toContainText('上次发送的结果尚未确认');
  await expect(modal.getByText('改进合并请求的检查流程')).toBeVisible();
  await expect(button(modal, '引用到草稿')).toBeDisabled();
  expect(fixture.requests.some(input => input.action.startsWith('forward'))).toBe(false);
  await shot(page, 'local-forward-pending');
});

test('append requires a new selection if the conversation moved to a different project', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(remote, 'Dot', 'D:\\Projects\\reviews');
  fixture.receive();
  await open(page, 'remote', fixture);
  await button(panel(page), '追加到对话').click();
  const modal = dialog(page);
  const send = button(modal, '引用到草稿');
  await modal.getByText('改进合并请求的检查流程').click();
  fixture.status = 409;
  fixture.problem = 'project_mismatch';
  await send.click();
  await expect(modal.getByRole('alert')).toContainText('此对话不在当前项目中');
  await expect(send).toBeDisabled();
  await expect(modal).toContainText(fixture.messages[0].title);
  await shot(page, 'remote-forward-mismatch');
  fixture.status = 200;
  await chooseProject(page, '全部项目');
  await modal.getByText('同步服务的异常处理').click();
  await expect(modal.getByRole('alert')).toHaveCount(0);
  await expect(send).toBeEnabled();
  await referenceMessage(page, fixture);
});

test('retrying a project lookup never submits a directory or replaces the draft', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(remote);
  fixture.receive();
  await open(page, 'web', fixture);
  await button(panel(page), '新建对话').click();
  const modal = dialog(page);
  const field = projectSelect(page);
  await expect(modal).toContainText(fixture.messages[0].title);
  await field.press('Enter');
  await expect(page.getByRole('option').filter({ hasText: '代码评审' })).toBeVisible();
  await field.fill('D:\\missing');
  await expect(page.getByText('未找到项目', { exact: true })).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(0);
  fixture.status = 503;
  await field.fill('评审');
  await expect(page.getByText('部分项目未能加载，请重试。')).toBeVisible();
  await shot(page, 'web-forward-lookup-error');
  fixture.status = 200;
  await button(page.locator('.ant-select-dropdown:visible'), '刷新').click();
  await page.getByRole('option').filter({ hasText: '代码评审' }).click();
  await expect(modal.locator('code')).toHaveText('D:\\Projects\\reviews');
  await expect(modal).toContainText(fixture.messages[0].title);
  expect(fixture.requests.some(input => input.action.startsWith('forward'))).toBe(false);
});

test('Web keeps credentials and the guide in the active language', async ({ page }) => {
  const fixture = new HookFixture();
  await open(page, 'web', fixture);
  const change = (locale: string) => page.evaluate(next => {
    const key = 'codex-switch.web.language.v1';
    localStorage.setItem(key, next);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue: next }));
  }, locale);
  await change('en');
  await button(panel(page), 'Create webhook').click();
  await dialog(page).getByRole('textbox').fill('Dot');
  await button(dialog(page), 'Create webhook').click();
  await expect(dialog(page)).toContainText(demoKey);
  await shot(page, 'web-english-key');
  await change('zh');
  await expect(dialog(page)).toContainText(demoKey);
  await button(dialog(page), '我已保存').click();
  await expect(panel(page).locator('pre')).toContainText('代码评审');
  expect(fixture.hooks).toHaveLength(1);
  fixture.receive(1, remote);
  await button(panel(page), '刷新').click();
  await panel(page).getByRole('button', { name: /^收件箱/ }).click();
  await panel(page).getByRole('button', { name: /PR #42/ }).click();
  await button(panel(page), '追加到对话').click();
  const modal = dialog(page);
  await modal.getByText('改进合并请求的检查流程').click();
  await change('en');
  await expect(modal.getByRole('combobox', { name: 'Execution computer' })).toBeEnabled();
  await expect(modal).toContainText('All projects');
  await expect(modal).toContainText('Add your instructions before sending');
  await expect(button(modal, 'Add to draft')).toBeEnabled();
  await shot(page, 'web-forward-english');
  await change('zh');
  await expect(projectSelect(page)).toBeEnabled();
  await expect(button(modal, '引用到草稿')).toBeEnabled();
});

for (const mode of modes) {
  for (const size of [14, 20]) for (const dark of [false, true]) {
    const variant = [mode, dark ? 'dark' : 'light', size].join('-');
    test(variant + ' shows fit and overflow states with keyboard and mouse access', async ({ page }) => {
      const fixture = new HookFixture();
      fixture.create(local);
      fixture.receive(2);
      await open(page, mode, fixture, size, dark);
      const root = panel(page);
      const rows = root.locator('aside [aria-label="收件箱"]');
      await expect(rows.getByRole('button')).toHaveCount(2);
      await expect(root.locator('header').getByRole('button')).toHaveAccessibleName('刷新');
      await expect(root.getByRole('article')).toContainText('网络超时');
      const bodySize = await root.getByRole('textbox').evaluate(el => getComputedStyle(el).fontSize);
      await expect(root.getByRole('article')).toHaveCSS('font-size', bodySize);
      const defaultSize = mode === 'web' ? 14 : 12;
      if (size === 14) expect(bodySize).toBe(defaultSize + 'px');
      else expect(parseFloat(bodySize)).toBeGreaterThan(defaultSize);
      const metrics = () => rows.evaluate(el => ({
        overflow: el.scrollHeight > el.clientHeight, width: getComputedStyle(el, '::-webkit-scrollbar').width,
        right: el.getBoundingClientRect().right, edge: el.closest('aside')!.getBoundingClientRect().right,
      }));
      const fit = await metrics();
      expect(fit.overflow).toBe(false);
      expect(fit.width).toBe('8px');
      expect(Math.abs(fit.right - fit.edge)).toBeLessThanOrEqual(1);
      await shot(page, variant + '-fit');
      fixture.receive(45);
      await button(root, '刷新').click();
      await expect(rows.getByRole('listitem').first()).toHaveAttribute('aria-setsize', '45');
      expect(await rows.getByRole('button').count()).toBeLessThan(45);
      expect((await metrics()).overflow).toBe(true);
      await rows.hover();
      await page.mouse.wheel(0, 16000);
      await expect(rows.getByRole('button', { name: /PR #86/ })).toBeInViewport();
      await rows.getByRole('button').last().click();
      await expect(root.getByRole('article')).toContainText('PR #86');
      await shot(page, variant + '-overflow');
      await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 750 });
      await expect(root.getByRole('article')).toBeVisible();
      expect(await root.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
      await shot(page, variant + '-narrow');
      if (size === 20) {
        await button(root, '追加到对话').click();
        await dialog(page).getByText('更新使用指南').click();
        const editor = dialog(page).getByPlaceholder('搜索对话');
        await editor.focus();
        await expect(editor).toBeInViewport();
        await shot(page, variant + '-append');
        await page.keyboard.press('Escape');
        await expect(dialog(page)).toHaveCount(0);
      }
      fixture.connected = false;
      await button(root, '刷新').click();
      await expect(button(root, '新建对话')).toBeDisabled();
      await expect(root.getByRole('article')).toContainText('仍可接收消息');
      await shot(page, variant + '-offline');
      await button(root, '标记为已处理').click();
      await expect(button(root, '恢复待处理')).toBeVisible();
      await button(root, '管理 Webhook').click();
      if (await root.locator('aside').isVisible()) await root.locator('aside').getByText('Dot').click();
      await button(root, '停止对话').click();
      await expect(root.locator('pre')).toContainText('conversation.stop');
      await shot(page, variant + '-guide');
      if (size === 20 && dark) {
        await button(root, '创建 Webhook').click();
        const name = dialog(page).getByRole('textbox');
        await name.fill('Dot');
        await expect(name).toHaveCSS('font-size', bodySize);
        await shot(page, variant + '-create');
        await button(dialog(page), '创建 Webhook').click();
        await expect(dialog(page)).toContainText(demoKey);
        await expect(button(dialog(page), '复制密钥')).toBeInViewport();
        await shot(page, variant + '-key');
        await button(dialog(page), '我已保存').click();
        await expect(page.getByText(demoKey)).toHaveCount(0);
      }
    });
  }
}
