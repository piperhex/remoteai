import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { demoKey, HookFixture, local, remote, reviews, type Mode } from './webhooks-fixture';
import { button, checkFormScrollbar, chooseComputer, computerSelect, dialog, open, panel, shot } from './webhooks-ui';
import { checkAppendTarget, checkCreateTarget, checkForwardLists } from './webhooks-forwarding';

const modes: Mode[] = ['local', 'remote', 'web'];
const hookName = 'Dot · 评审通知';
const save = (page: Page) => dialog(page).getByRole('button', { name: /^保\s*存$/ });
const editor = (page: Page) => button(panel(page), '设置电脑和项目');
const readClipboard = (page: Page) => page.evaluate(async () =>
  (await navigator.clipboard.readText()).replaceAll('\r\n', '\n'));

function checkGuideContents(guide: string, fixture: HookFixture, perRequest: boolean) {
  const address = 'https://hooks.example.org/relay/api/v1/webhooks/' + fixture.hooks[0].id;
  expect(guide.split(address)).toHaveLength(9);
  expect(guide.split('Authorization: Bearer $WEBHOOK_KEY')).toHaveLength(9);
  expect(guide.match(/--data-binary @- <<'JSON'/g)).toHaveLength(8);
  expect(guide.match(/^JSON$/gm)).toHaveLength(8);
  expect(guide.match(/^## /gm)).toHaveLength(8);
  expect(guide).toContain('列出设备 · device.list');
  expect(guide).toContain('发送消息 · message');
  expect(guide).toContain('不会自动开始对话');
  expect(guide).toContain('核对 PR #42 的评审意见');
  expect(guide).toContain('THREAD_ID');
  expect(guide).toContain('TURN_ID');
  expect(guide).not.toContain(demoKey);
  expect(guide).not.toContain('map.test');
  expect(guide).not.toContain(hookName);
  expect(guide.match(/"title":/g)).toHaveLength(2);
  expect(guide.match(/"deviceId": "DEVICE_ID"/g) ?? []).toHaveLength(perRequest ? 7 : 0);
  if (perRequest) {
    expect(guide).not.toContain(remote);
    expect(guide).not.toContain('Projects');
    expect(guide).not.toContain('Office PC');
    return;
  }
  const samples = [...guide.matchAll(/<<'JSON'\n([\s\S]*?)\nJSON/g)];
  expect(samples).toHaveLength(8);
  expect(guide.match(/Office PC/g)).toHaveLength(8);
  for (const [, json] of samples) expect(JSON.parse(json)).toMatchObject({ deviceId: remote, cwd: reviews });
}

async function checkGuide(page: Page, mode: Mode, fixture: HookFixture, perRequest: boolean) {
  const root = panel(page);
  const buttonAll = button(root, '复制全部示例');
  const code = root.locator('pre');
  await expect(code).toContainText('"title"');
  await expect(code).toContainText('"action": "message"');
  await expect(code).toContainText(`"deviceId": "${perRequest ? 'DEVICE_ID' : remote}"`);
  if (perRequest) await expect(code).not.toContainText('"cwd"');
  else await expect(code).toContainText(`"cwd": ${JSON.stringify(reviews)}`);
  await code.scrollIntoViewIfNeeded();
  await shot(page, mode + (perRequest ? '-request-message' : '-fixed-message'));
  const message = await code.innerText();
  await button(root, '列出设备').click();
  await expect(code).toContainText('"action": "device.list"');
  if (perRequest) await expect(code).not.toContainText('deviceId');
  else await expect(code).toContainText(`"deviceId": "${remote}"`);
  const devices = await code.innerText();
  await button(root, '复制示例').click();
  await expect.poll(() => readClipboard(page)).toBe(devices);
  expect(await readClipboard(page)).not.toContain('conversation.stop');
  await expect(button(root, '复制示例')).toBeVisible();
  await buttonAll.scrollIntoViewIfNeeded();
  const aligned = await buttonAll.evaluate(node => {
    const box = node.getBoundingClientRect();
    const parent = node.parentElement!;
    const heading = parent.querySelector('h3')!.getBoundingClientRect();
    return Math.abs(box.right - parent.getBoundingClientRect().right) < 2
      && Math.abs(box.top + box.height / 2 - heading.top - heading.height / 2) < 2;
  });
  expect(aligned).toBe(true);
  await shot(page, mode + (perRequest ? '-request-examples' : '-fixed-examples'));
  await buttonAll.click();
  await expect.poll(() => readClipboard(page)).toContain('conversation.stop');
  await expect(button(root, '已复制')).toHaveCount(1);
  const guide = await readClipboard(page);
  checkGuideContents(guide, fixture, perRequest);
  expect(guide).toContain(message);
  expect(guide).toContain(devices);
  await test.info().attach(mode + (perRequest ? '-request-guide' : '-fixed-guide'), {
    body: guide, contentType: 'text/markdown',
  });
  await shot(page, mode + (perRequest ? '-request-copied' : '-fixed-copied'));
  await button(root, '发送消息').click();
  await button(root, '复制示例').click();
  await expect.poll(() => readClipboard(page)).toBe(message);
}

async function createUnbound(page: Page, mode: Mode, fixture: HookFixture) {
  const root = panel(page);
  await button(root, '创建 Webhook').click();
  const modal = dialog(page);
  const name = modal.getByRole('textbox', { name: '名称' });
  await name.fill(hookName);
  await expect(modal).toContainText('由调用方指定');
  await expect(modal).toContainText('任一电脑');
  await expect(name).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(modal.locator('strong').first()).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await shot(page, mode + '-request-create');
  await button(modal, '创建 Webhook').click();
  await button(modal, '我已保存').click();
  expect(fixture.requests).toContainEqual({ action: 'createUnbound', name: hookName });
  await checkGuide(page, mode, fixture, true);
}

async function editBinding(page: Page, mode: Mode, fixture: HookFixture) {
  const root = panel(page);
  const modal = dialog(page);
  const id = fixture.hooks[0].id;
  await editor(page).click();
  await chooseComputer(page, 'Office PC');
  await button(modal, '选择项目').click();
  await expect(modal.getByText('远程助手')).toHaveCount(0);
  await modal.getByText('代码评审', { exact: true }).click();
  await shot(page, mode + '-fixed-project');
  await save(page).click();
  await expect(root.getByText(reviews, { exact: true })).toBeVisible();
  expect(fixture.requests).toContainEqual({ action: 'setTarget', id, deviceId: remote, cwd: reviews });
  await checkGuide(page, mode, fixture, false);
  await editor(page).click();
  await chooseComputer(page, 'Studio PC');
  await expect(modal).not.toContainText(reviews);
  await expect(modal.getByText('远程助手')).toBeVisible();
  await save(page).click();
  await expect(root.getByRole('article')).toContainText('Studio PC');
  await expect(root.locator('pre')).toContainText(local);
  await expect(root.locator('pre')).not.toContainText('Projects');
  await expect(root.locator('pre')).not.toContainText(remote);
  expect(fixture.hooks[0]).toMatchObject({ id, deviceId: local, defaultCwd: undefined });
  await editor(page).click();
  await chooseComputer(page, '由调用方指定');
  await shot(page, mode + '-clear-target');
  await save(page).click();
  await expect(root.locator('pre')).toContainText('DEVICE_ID');
  await expect(root.locator('pre')).not.toContainText(local);
  expect(fixture.requests).toContainEqual({ action: 'clearTarget', id });
  expect(fixture.hooks[1]).toMatchObject({ deviceId: remote, defaultCwd: reviews });
}

for (const mode of modes) {
  test(mode + ' clears copied feedback when the operation or configured project changes', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(remote, 'Office CI', reviews);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, mode, fixture);
    const root = panel(page);
    const code = root.locator('pre');
    await button(root, '管理 Webhook').click();
    await root.locator('aside').getByText('Office CI').click();
    await expect(code).toContainText(reviews);
    await button(root, '复制示例').click();
    await expect(button(root, '已复制')).toBeVisible();
    await button(root, '列出项目').click();
    await expect(code).toContainText('"action": "project.list"');
    expect(await button(root, '复制示例').isVisible()).toBe(true);
    await button(root, '复制全部示例').click();
    await expect(button(root, '已复制')).toBeVisible();
    const previous = await readClipboard(page);
    expect(previous).toContain(reviews);
    const next = 'D:\\Projects\\empty';
    fixture.hooks[0].defaultCwd = next;
    await button(root, '刷新').click();
    await expect(code).toContainText(next);
    expect(await button(root, '复制全部示例').isVisible()).toBe(true);
    expect(await readClipboard(page)).toBe(previous);
    await code.scrollIntoViewIfNeeded();
    await shot(page, mode + '-changed-project');
    await button(root, '复制全部示例').click();
    await expect.poll(() => readClipboard(page)).toContain(next);
    expect(await readClipboard(page)).not.toContain(reviews);
  });

  test(mode + ' updates all examples when switching hooks and connecting to a previous server', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(local, 'Studio CI');
    fixture.create(remote, 'Office CI', reviews);
    await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
    await open(page, mode, fixture);
    await page.setViewportSize({ width: 1600, height: 1080 });
    const root = panel(page);
    const code = root.locator('pre');
    await button(root, '管理 Webhook').click();
    await root.locator('aside').getByText('Office CI').click();
    await expect(code).toContainText('Office PC');
    await expect(code).toContainText(`"cwd": ${JSON.stringify(reviews)}`);
    await expect(code).toContainText(`"deviceId": "${remote}"`);
    await shot(page, mode + '-configured-message');
    await button(root, '复制全部示例').click();
    await expect.poll(() => readClipboard(page)).toContain('conversation.stop');
    const guide = await readClipboard(page);
    expect(guide).not.toContain(local);
    await shot(page, mode + '-configured-copied');
    const actions = ['发送消息', '列出设备', '列出项目', '新建对话', '查询对话列表', '查看对话', '追加到对话', '停止对话'];
    for (const label of actions) {
      await button(root, label).click();
      await expect(button(root, label)).toHaveAttribute('aria-pressed', 'true');
      expect(guide).toContain(await code.innerText());
    }
    await root.locator('aside').getByText('Studio CI').click();
    await expect(code).toContainText(local);
    await expect(code).not.toContainText(remote);
    await button(root, '复制全部示例').click();
    await expect.poll(() => readClipboard(page)).toContain(local);
    const changed = await readClipboard(page);
    expect(changed).not.toContain(remote);
    expect(changed).not.toContain('Projects');
    expect(changed).not.toContain('"cwd"');
    await root.locator('aside').getByText('Office CI').click();
    fixture.requestTargets = false;
    await button(root, '刷新').click();
    await expect(code).not.toContainText('"cwd"');
    await expect(code).toContainText(reviews);
    await expect(code).toContainText(remote);
    await button(root, '列出设备').click();
    await expect(code).not.toContainText('"deviceId"');
    await expect(code).toContainText(remote);
    await button(root, '新建对话').click();
    await expect(code).toContainText(`"cwd": ${JSON.stringify(reviews)}`);
    await expect(code).toContainText(`"deviceId": "${remote}"`);
    await shot(page, mode + '-previous-conversation');
  });

  test(mode + ' honors the project specified by an incoming message when creating or appending', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(remote, 'Dot', 'D:\\Projects\\empty');
    fixture.receive();
    fixture.messages[0].cwd = reviews;
    await open(page, mode, fixture);
    const root = panel(page);
    const modal = dialog(page);
    await button(root, '新建对话').click();
    await expect(modal.locator('code')).toHaveText(reviews);
    await expect(modal).toContainText('代码评审');
    await chooseComputer(page, 'Studio PC');
    await expect(modal.locator('code')).toHaveCount(0);
    await expect(modal).not.toContainText(reviews);
    await page.keyboard.press('Escape');
    await button(root, '追加到对话').click();
    await expect(modal.locator('code')).toHaveText(reviews);
    await modal.getByText('改进合并请求的检查流程').click();
    await expect(modal.getByText('同步服务的异常处理')).toHaveCount(0);
    await shot(page, mode + '-message-project');
    await button(modal, '确认发送').click();
    await expect(root.getByText('已发送到对话')).toBeVisible();
    expect(fixture.requests.find(req => req.action === 'forwardTo')).toMatchObject({
      deviceId: remote, cwd: reviews, threadId: 'thread-2',
    });
    expect(fixture.hooks[0].defaultCwd).toBe('D:\\Projects\\empty');
  });

  test(mode + ' targets one computer per webhook and copies the complete Agent guide', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    const fixture = new HookFixture();
    fixture.publicBaseUrl = 'https://hooks.example.org/relay';
    fixture.create(remote, 'Office · CI', reviews);
    await open(page, mode, fixture);
    await createUnbound(page, mode, fixture);
    await editBinding(page, mode, fixture);
  });

  test(mode + ' keeps the previous server functional without advertising unsupported operations', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.deviceRouting = false;
    fixture.requestTargets = false;
    fixture.forwardTargets = false;
    await open(page, mode, fixture);
    await button(panel(page), '创建 Webhook').click();
    await expect(dialog(page).getByRole('combobox')).toHaveCount(0);
    await expect(dialog(page)).toContainText(mode === 'web' ? 'Office PC' : 'Studio PC');
    await dialog(page).getByRole('textbox').fill('Legacy');
    await button(dialog(page), '创建 Webhook').click();
    await button(dialog(page), '我已保存').click();
    await expect(button(panel(page), '设置默认项目')).toBeVisible();
    await expect(button(panel(page), '列出设备')).toHaveCount(0);
    await expect(button(panel(page), '复制全部示例')).toBeEnabled();
    expect(fixture.hooks[0].deviceId).toBe(mode === 'web' ? remote : local);
    await expect(panel(page).locator('pre')).not.toContainText('"deviceId"');
    await shot(page, mode + '-legacy-guide');
  });
}

for (const mode of modes) for (const size of [14, 20]) for (const dark of [false, true]) {
  const variant = [mode, dark ? 'dark' : 'light', size].join('-');
  test(variant + ' wraps a configured project in a narrow example without changing the JSON', async ({ page }) => {
    const fixture = new HookFixture();
    const cwd = 'D:\\Projects\\研发资料\\' + 'long-project-name-'.repeat(5) + '评审 A';
    fixture.create(remote, 'Office CI', cwd);
    await open(page, mode, fixture, size, dark);
    const root = panel(page);
    await button(root, '管理 Webhook').click();
    await root.locator('aside').getByText('Office CI').click();
    await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 850 });
    await button(root, '查询对话列表').click();
    const code = root.locator('pre');
    await expect(code).toContainText(`"cwd": ${JSON.stringify(cwd)}`);
    await expect(code).toContainText(remote);
    await code.scrollIntoViewIfNeeded();
    for (const element of [root, root.getByRole('article'), code]) {
      expect(await element.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    await shot(page, variant + '-configured-narrow');
  });

  test(variant + ' selects the last computer in a narrow window', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.create(local);
    fixture.inactive.add(remote);
    await open(page, mode, fixture, size, dark);
    await page.setViewportSize({ width: mode === 'web' ? 912 : 840, height: 750 });
    const root = panel(page);
    await button(root, '创建 Webhook').click();
    const modal = dialog(page);
    const combo = modal.getByRole('combobox', { name: '执行电脑' });
    const list = page.locator('.ant-select-dropdown:visible .rc-virtual-list-holder');
    const dimensions = () => list.evaluate(el => ({
      overflow: el.scrollHeight > el.clientHeight + 1,
      cropped: el.scrollWidth > el.clientWidth + 1,
      width: getComputedStyle(el, '::-webkit-scrollbar').width,
      aligned: Math.abs(el.getBoundingClientRect().right
        - el.closest('.ant-select-dropdown')!.getBoundingClientRect().right) < 2,
    }));
    await combo.press('Enter');
    await expect(page.getByRole('option')).toHaveCount(3);
    await expect(page.getByRole('option').filter({ hasText: 'Office PC' })).toContainText('暂不可用');
    await shot(page, variant + '-devices-fit');
    await checkFormScrollbar(page);
    await expect(list).toHaveCSS('scrollbar-color', 'auto');
    const fieldWidth = await computerSelect(page).evaluate(node => node.getBoundingClientRect().width);
    expect(Math.abs(await list.evaluate(el => el.getBoundingClientRect().width) - fieldWidth)).toBeLessThan(2);
    expect(await dimensions()).toEqual({ overflow: false, cropped: false, aligned: true, width: '8px' });
    await page.keyboard.press('Escape');
    await expect(modal).toBeVisible();
    fixture.extraComputers = Array.from({ length: 16 }, (_, i) =>
      ({ name: 'Team PC ' + (i + 1), deviceId: randomUUID() }));
    await modal.getByRole('button', { name: /^取\s*消$/ }).click();
    await button(root, '刷新').click();
    await button(root, '创建 Webhook').click();
    await modal.getByRole('textbox').fill('Dot');
    await computerSelect(page).click();
    await expect(page.getByRole('option')).toHaveCount(19);
    expect(await dimensions()).toEqual({ overflow: true, cropped: false, aligned: true, width: '8px' });
    await list.hover();
    await page.mouse.wheel(0, 3000);
    const last = page.getByRole('option').last();
    await expect(last).toBeInViewport();
    await shot(page, variant + '-devices-overflow');
    await last.click();
    await expect(modal).toContainText('Team PC 16');
    await shot(page, variant + '-devices-selected');
    await button(modal, '创建 Webhook').click();
    await button(modal, '我已保存').click();
    await expect(root.getByRole('article')).toContainText('Team PC 16');
    expect(fixture.hooks[0].deviceId).toBe(fixture.extraComputers.at(-1)?.deviceId);
    await button(root, '列出设备').click();
    await button(root, '复制全部示例').scrollIntoViewIfNeeded();
    await shot(page, variant + '-devices-guide');
  });
}

for (const mode of modes) {
  test(mode + ' forwards a review to a new project on an online computer', async ({ page }) => {
    await checkCreateTarget(page, mode);
  });

  test(mode + ' scopes an inbox append to the chosen computer and project', async ({ page }) => {
    await checkAppendTarget(page, mode);
  });

  for (const size of [14, 20]) for (const dark of [false, true]) {
    const variant = [mode, dark ? 'dark' : 'light', size].join('-');
    test(variant + ' fits the forwarding controls and scrolls to the final project', async ({ page }) => {
      await checkForwardLists(page, mode, size, dark);
    });
  }

  test(mode + ' keeps earlier deliveries on their original computer after binding a project', async ({ page }) => {
    const fixture = new HookFixture();
    fixture.reply({ action: 'createUnbound', name: hookName });
    fixture.receive(1, local);
    await open(page, mode, fixture);
    const root = panel(page);
    const modal = dialog(page);
    await button(root, '管理 Webhook').click();
    await editor(page).click();
    await button(modal, '选择项目').click();
    await modal.getByText('代码评审', { exact: true }).click();
    await save(page).click();
    await expect(root.getByText(reviews, { exact: true })).toBeVisible();
    expect(fixture.hooks[0]).toMatchObject({ deviceId: remote, defaultCwd: reviews });
    await root.getByRole('button', { name: /^收件箱/ }).click();
    await button(root, '新建对话').click();
    await expect(modal).toContainText('Studio PC');
    await expect(modal).toContainText('不指定项目');
    await expect(modal.getByPlaceholder(/输入项目的绝对路径/)).toHaveCount(0);
    await shot(page, mode + '-original-computer');
    await button(modal, '确认发送').click();
    await expect(root.getByText('已发送到对话')).toBeVisible();
    const { id, message } = fixture.messages[0];
    expect(fixture.requests.filter(item => item.action.startsWith('forward'))).toEqual([
      { action: 'forwardTo', id, deviceId: local, cwd: '', message },
    ]);
  });
}
