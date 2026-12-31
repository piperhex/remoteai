import { expect, test, type Page } from '@playwright/test';
import { operation } from './library-document-operations';
import { navigation, openDraft } from './library-reference-host';
import { swipeToEnd } from './mind-map-support';
import { withInbox, type Client } from './webhooks-chat';
import { HookFixture, local, remote, reviews, start } from './webhooks-fixture';
import { chooseProject } from './webhooks-forwarding';
import { button, chooseComputer, dialog, openList, panel, shot } from './webhooks-ui';

const add = (page: Page) => button(dialog(page), '引用到草稿');
const allPending = (page: Page) => panel(page).getByRole('checkbox', { name: '全选待处理' });
const rows = (page: Page) => panel(page).locator('div[aria-label="收件箱"]').getByRole('checkbox');
const chip = (page: Page) => page.locator('button[aria-label^="移除"][aria-label*="[Webhook]"]:visible');
const original = '保留这段原有的说明。';
const instruction = '请核对这些评审，只将第一条标记为已处理。';

async function enterInbox(page: Page, mode: Client) {
  await navigation(page, mode, '发现').click();
  const entry = mode === 'phone' ? page.locator('.discovery-list') : page.getByRole('group', { name: 'Webhook' });
  if (!await panel(page).isVisible()) await button(entry, 'Webhook').click();
}

async function selectPending(page: Page, mode: Client) {
  await enterInbox(page, mode);
  const root = panel(page);
  await button(root, '批量选择').click();
  await expect(button(root, '新建对话')).toBeDisabled();
  await expect(button(root, '追加到对话')).toBeDisabled();
  await rows(page).first().check();
  await expect(root.getByText('已选 1 条')).toBeVisible();
  await root.getByPlaceholder('搜索消息或来源').fill('#43');
  await expect(rows(page)).toHaveCount(1);
  await allPending(page).check();
  await expect(root.getByText('已选 18 条')).toBeVisible();
  await expect(root.getByRole('listitem').first()).toHaveAttribute('aria-setsize', '19');
  await expect(rows(page).nth(2)).not.toBeChecked();
  await expect(rows(page).last()).toBeChecked();
  await expect(allPending(page)).toBeChecked();
  await shot(page, mode + '-batch-pending');
}

async function addSingleReference(page: Page, mode: Client) {
  await enterInbox(page, mode);
  const root = panel(page);
  await root.getByRole('button', { name: /PR #44/ }).click();
  await button(root, '追加到对话').click();
  await dialog(page).getByText('发布准备').click();
  await add(page).click();
  await expect(chip(page)).toHaveCount(2, { timeout: 20_000 });
  await expect(chip(page).first()).toHaveAccessibleName(/18 条消息/);
  await expect(chip(page).last()).toHaveAccessibleName(/PR #44/);
  await shot(page, mode + '-batch-keeps-attachments');
  await chip(page).last().click();
  await expect(chip(page)).toHaveCount(1);
  await expect(chip(page)).toHaveAccessibleName(/18 条消息/);
}

async function submitReference(page: Page, host: Page) {
  await button(page, '发送消息').filter({ visible: true }).first().click();
  await host.waitForFunction(() => !!window.discoveryAgent?.attachments?.length, undefined, { timeout: 20_000 });
  const files = await host.evaluate(() => window.discoveryAgent!.attachments!);
  expect(files).toHaveLength(1);
  expect(files[0].discovery?.module).toBe('webhooks');
  return JSON.parse(Buffer.from(files[0].data!, 'base64').toString('utf8'));
}

async function submitAndChangeStatus(page: Page, host: Page, fixture: HookFixture) {
  const pending = fixture.messages.filter(item => !item.handled);
  const id = pending[0].id;
  const foreign = fixture.messages[2].id;
  const snapshot = await submitReference(page, host);
  expect(snapshot.messages).toEqual(pending.map(({ id, createdAt, source, title, message, handled }) =>
    ({ id, createdAt, source, title, message, handled })));
  const changes = ['resolve', 'reopen', 'forward', 'forwardTo'];
  const changed = () => fixture.requests.filter(req => changes.includes(req.action));
  expect(changed()).toEqual([]);
  const update = (messageIds: string[], handled: boolean) =>
    operation(host, 'webhooks', { action: 'setStatus', messageIds, handled });
  const query = (messageIds?: string[]) => operation(host, 'webhooks', { action: 'getStatus', messageIds });
  const first = fixture.requests.length;
  expect(await update([id, foreign], true)).toEqual({ status: 'invalid' });
  expect(await query([id, foreign])).toEqual({ status: 'invalid' });
  expect(fixture.requests.slice(first)).toEqual([]);
  expect(await query()).toEqual({ status: 'statuses', messages: pending.map(({ id, handled }) => ({ id, handled })) });
  expect(changed()).toEqual([]);
  expect(await update([id], true)).toEqual({ status: 'updated', messageIds: [id] });
  expect(fixture.messages[0].handled).toBe(true);
  const subset = [pending[1].id, id];
  expect(await query(subset)).toEqual({ status: 'statuses',
    messages: [{ id: subset[0], handled: false }, { id, handled: true }] });
  expect(await update([id], false)).toEqual({ status: 'updated', messageIds: [id] });
  expect(changed()).toEqual([{ action: 'resolve', id }, { action: 'reopen', id }]);
  expect(fixture.messages[0].handled).toBe(false);
  expect(await query([id])).toEqual({ status: 'statuses', messages: [{ id, handled: false }] });
  expect(fixture.requests.slice(first).filter(req => !changes.includes(req.action) && req.action !== 'pending'))
    .toEqual([pending.map(row => row.id), subset, [id]].map(ids => ({ action: 'inboxStatuses', ids })));
}

async function exercise(page: Page, mode: Client, append: boolean) {
  await withInbox(page, mode, async (fixture, requests, host) => {
    const input = await openDraft(page, mode);
    await input.fill(original);
    await selectPending(page, mode);
    const pages = fixture.requests.filter(item => item.action === 'inboxIndex' && item.cursor && !item.search);
    expect(pages.length).toBeGreaterThanOrEqual(2);
    await button(panel(page), append ? '追加到对话' : '新建对话').click();
    await expect(dialog(page)).toContainText('已选 18 条');
    await expect(dialog(page)).toContainText('你可以补充说明后再发送');
    await expect(dialog(page).getByRole('radio')).toHaveCount(0);
    const summary = dialog(page).locator('summary');
    await summary.click();
    await expect(dialog(page).locator('details li')).toHaveCount(18);
    await expect(dialog(page).locator('details')).not.toContainText('PR #44');
    await shot(page, mode + '-batch-selection-preview');
    await summary.click();
    const project = mode === 'local' ? 'C:\\Code\\remoteai' : reviews;
    if (append) {
      await expect(add(page)).toBeDisabled();
      await dialog(page).getByText('发布准备').click();
    } else {
      await chooseProject(page, mode === 'local' ? '远程助手' : '代码评审');
      await expect(dialog(page).locator('code')).toHaveText(project);
    }
    const flow = mode + (append ? '-batch-append' : '-batch-new');
    await shot(page, flow + '-target');
    await add(page).click();
    await expect(input).toBeEditable({ timeout: 25_000 });
    await expect(chip(page)).toHaveCount(1, { timeout: 20_000 });
    await expect(chip(page)).toHaveAccessibleName(/18 条消息/);
    if (mode === 'local') await expect(input).toHaveText(append ? original : '');
    else await expect(input).toHaveValue(append ? original : '');
    await input.fill((append ? original : '') + instruction);
    await shot(page, flow + '-draft');
    expect(await requests()).toEqual([]);
    expect(await host.evaluate(() => window.discoveryAgent?.attachments)).toBeUndefined();
    expect(fixture.messages.filter(item => item.handled)).toHaveLength(1);
    if (append) {
      await addSingleReference(page, mode);
      await chip(page).click();
      await expect(chip(page)).toHaveCount(0);
      if (mode === 'local') await expect(input).toHaveText(original + instruction);
      else await expect(input).toHaveValue(original + instruction);
      expect(await requests()).toEqual([]);
    } else {
      await submitAndChangeStatus(page, host, fixture);
      expect((await requests()).filter(item => item.operation === 'start')).toEqual([
        expect.objectContaining({ cwd: project }),
      ]);
    }
  });
}

async function layout(page: Page, mode: Client, size: number, dark: boolean) {
  const fixture = new HookFixture();
  fixture.create(mode === 'local' ? local : remote);
  fixture.receive(2);
  const name = [mode, dark ? 'dark' : 'light', size, 'batch'].join('-');
  if (mode === 'phone') {
    await start(page, mode, fixture, size, dark);
    await button(page.locator('.discovery-list'), 'Webhook').tap();
  } else await openList(page, mode, fixture, size, dark);
  const root = panel(page);
  await button(root, '批量选择').click();
  const list = root.locator('div[aria-label="收件箱"]');
  const metrics = () => list.evaluate(el => ({
    overflow: el.scrollHeight > el.clientHeight + 1,
    fits: el.scrollWidth <= el.clientWidth + 1,
    edge: Math.abs(el.getBoundingClientRect().right - el.parentElement!.getBoundingClientRect().right) < 2,
    width: getComputedStyle(el, '::-webkit-scrollbar').width,
  }));
  await rows(page).first().check();
  await expect(rows(page).first()).toBeChecked();
  const aligned = await rows(page).first().evaluate(el => {
    const check = el.getBoundingClientRect();
    const row = el.closest('label')!.querySelector('strong')!.parentElement!.getBoundingClientRect();
    return Math.abs(check.top + check.height / 2 - row.top - row.height / 2) < 2;
  });
  expect(aligned).toBe(true);
  await expect(root.getByText('已选 1 条')).toBeVisible();
  await expect(button(root, '新建对话')).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  expect(await metrics()).toEqual({ overflow: false, fits: true, edge: true, width: '8px' });
  await shot(page, name + '-fit');
  fixture.receive(10);
  await button(root, '刷新').click();
  await expect(root.getByRole('listitem').first()).toHaveAttribute('aria-setsize', '10');
  await expect(root.getByText('已选 0 条')).toBeVisible();
  await allPending(page).check();
  await page.setViewportSize(mode === 'phone' ? { width: 320, height: 640 }
    : { width: mode === 'web' ? 912 : 840, height: 750 });
  expect(await metrics()).toEqual({ overflow: true, fits: true, edge: true, width: '8px' });
  if (mode === 'phone') await swipeToEnd(page, list);
  else { await list.hover(); await page.mouse.wheel(0, 5000); }
  await expect(root.getByRole('checkbox', { name: /PR #51/ })).toBeInViewport();
  await expect(rows(page).last()).toBeChecked();
  await expect(button(root, '新建对话')).toBeInViewport({ ratio: 1 });
  await expect(button(root, '追加到对话')).toBeInViewport({ ratio: 1 });
  const launcher = page.locator('button[aria-controls="remote-ai-help"]');
  if (await launcher.isVisible()) {
    const append = (await button(root, '追加到对话').boundingBox())!;
    expect(append.x + append.width).toBeLessThan((await launcher.boundingBox())!.x);
  }
  await shot(page, name + '-end');
  await button(root, '追加到对话').click();
  await dialog(page).getByText(mode === 'local' ? '整理反馈' : '改进合并请求的检查流程').click();
  await expect(add(page)).toBeEnabled();
  await expect(add(page)).toBeInViewport({ ratio: 1 });
  await shot(page, name + '-append');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test.describe('batch ' + mode, () => {
    if (mode === 'phone') test.use({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 851 } });
    test('prepares one new draft and allows scoped status changes after send', async ({ page }) => {
      await exercise(page, mode, false);
    });
    test('appends one removable reference to the selected existing draft', async ({ page }) => {
      await exercise(page, mode, true);
    });
    for (const size of [14, mode === 'phone' ? 18 : 20]) for (const dark of [false, true]) {
      test('fits selection controls and scrolls to the end ' + size + (dark ? ' dark' : ' light'), async ({ page }) => {
        await layout(page, mode, size, dark);
      });
    }
  });
}

test('manual selection across searches appends only the three chosen messages in chronological order', async ({ page }) => {
  await withInbox(page, 'local', async (fixture, requests, host) => {
    const input = await openDraft(page, 'local');
    await input.fill(original);
    const [latest, handled, oldest] = [fixture.messages[0], fixture.messages[2], fixture.messages[18]];
    latest.createdAt = '2026-12-28T01:30:00Z';
    oldest.createdAt = '2026-12-26T01:30:00Z';
    await enterInbox(page, 'local');
    const root = panel(page);
    await button(root, '批量选择').click();
    const search = root.getByPlaceholder('搜索消息或来源');
    for (const title of ['#44', '#42', '#60']) {
      await search.fill(title);
      await expect(rows(page)).toHaveCount(1);
      await rows(page).first().check();
    }
    await search.fill('');
    await expect(root.getByText('已选 3 条')).toBeVisible();
    await expect(allPending(page)).not.toBeChecked();
    await button(root, '追加到对话').click();
    await dialog(page).locator('summary').click();
    const selected = [oldest, handled, latest];
    await expect(dialog(page).locator('details li')).toHaveText(selected.map(entry => entry.title));
    await dialog(page).getByText('发布准备').click();
    await shot(page, 'local-batch-manual');
    await add(page).click();
    await expect(chip(page)).toHaveAccessibleName(/3 条消息/);
    await expect(input).toHaveText(original);
    const text = original + '请将第一条和第三条标为已处理。';
    await input.fill(text);
    expect(await requests()).toEqual([]);
    const snapshot = await submitReference(page, host);
    await expect.poll(requests).toEqual([expect.objectContaining({ operation: 'send', threadId: 'plan', text })]);
    expect(snapshot.messages.map((item: { id: string }) => item.id)).toEqual(selected.map(item => item.id));
    expect(fixture.messages.filter(item => item.handled)).toEqual([handled]);
    const messageIds = [oldest.id, latest.id];
    expect(await operation(host, 'webhooks', { action: 'setStatus', messageIds, handled: true }))
      .toEqual({ status: 'updated', messageIds });
    expect(fixture.messages.filter(item => item.handled)).toEqual([latest, handled, oldest]);
  });
});

test('batch selection is stable during deliveries and cannot silently include stale messages', async ({ page }) => {
  const fixture = new HookFixture();
  fixture.create(local);
  fixture.receive(3);
  await openList(page, 'local', fixture);
  const root = panel(page);
  await button(root, '批量选择').click();
  await allPending(page).check();
  await expect(root.getByText('已选 2 条')).toBeVisible();
  fixture.messages.unshift({ ...fixture.messages[0], id: remote, deviceId: remote, title: 'New review' });
  await button(root, '刷新').click();
  await expect(rows(page)).toHaveCount(4);
  await expect(rows(page).first()).not.toBeChecked();
  await expect(root.getByText('已选 2 条')).toBeVisible();
  await allPending(page).check();
  await expect(root.getByText('已选 3 条')).toBeVisible();
  await button(root, '新建对话').click();
  await expect(add(page)).toBeDisabled();
  await chooseComputer(page, 'Office PC');
  fixture.messages[1].handled = true;
  await add(page).click();
  await expect(dialog(page).getByRole('alert')).toContainText('所选消息的状态已变化');
  await expect(add(page)).toBeDisabled();
  await expect(dialog(page).locator(':focus')).toHaveCount(1);
  await expect(root.getByText('已选 2 条')).toBeVisible();
  await shot(page, 'local-batch-changed');
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toHaveCount(0);
  await expect(root.getByText('已选 2 条')).toBeVisible();
  await allPending(page).uncheck();
  await expect(root.getByText('已选 0 条')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(button(root, '批量选择')).toBeVisible();
  expect(fixture.requests.some(req => ['forward', 'forwardTo', 'resolve', 'reopen'].includes(req.action))).toBe(false);
});
