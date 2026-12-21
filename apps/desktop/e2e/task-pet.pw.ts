import { expect, test, type Locator, type Page } from '@playwright/test';
import { mkdir, readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { localBackend } from './cli-gui-support';
import { installPetWindowFixture } from './task-pet-window-fixture';
import type { Thread } from '../../../shared/conversation/types';

const screenshots = resolve('../../.codex-tmp/task-pet/screenshots');
test('opens a dedicated pet settings category from desktop navigation', async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 850 });
  await page.addInitScript(() => localStorage.setItem('codex-switch:language', 'zh'));
  await page.goto('/');
  await page.getByRole('button', { name: '设置', exact: true }).click();
  await page.getByRole('link', { name: '宠物', exact: true }).click();
  const group = page.locator('#settings-pets');
  await expect(group.getByRole('heading', { name: '宠物' })).toBeInViewport();
  await expect(group.getByRole('heading', { name: '宠物额度底座' })).toHaveCount(0);
  await expect(page.locator('#settings-appearance').getByRole('heading', { name: '宠物' })).toHaveCount(0);
  const enabled = group.getByRole('switch', { name: '显示宠物' });
  await expect(enabled).not.toBeChecked();
  await enabled.click();
  await expect(group.getByRole('radio', { name: '白龙娘' })).toBeChecked();
  await expect(group.getByRole('switch', { name: '数据卡片' })).toBeChecked();
  await group.screenshot({ path: resolve(screenshots, 'desktop-settings-pet-category.png') });
});
type Mode = 'local' | 'remote';
const thread: Thread = { id: 'report', cwd: '/workspace/release', name: '核对发布清单', preview: '', updatedAt: 20,
  turns: [{ id: 'turn', status: 'inProgress', items: [
    { id: 'user', type: 'userMessage', content: [{ type: 'text', text: '请核对本次更新的发布清单。' }] },
    { id: 'answer', type: 'agentMessage', text: '已完成文件检查，正在核对各平台的版本信息。' },
  ] }] };
const status = { type: 'active' };
const approval = { method: 'item/tool/requestUserInput', id: 'release-review',
  params: { threadId: thread.id, turnId: 'turn', questions: [{ id: 'channel', header: '发布渠道',
    question: '这次更新先发到哪个渠道？', options: [{ label: '预览版', description: '先让测试用户验证。' },
      { label: '正式版', description: '所有用户均可获取。' }] }] } };

const followUp = '展开龙娘的用量详情我看看';
async function mockTasks(page: Page, mode: Mode, completed = false) {
  const task = completed ? { ...thread, status: { type: 'idle' },
    turns: (thread.turns ?? []).map(turn => ({ ...turn, status: 'completed' })) } : { ...thread, status };
  const second = { ...thread, id: 'build', name: '检查桌面构建', status, turns: [] };
  await localBackend(page, true, { threads: mode === 'local' ? [task, second] : [] });
  if (mode === 'local') await page.route('**/__codex_switch__/api/invoke', async route => {
    if (route.request().postDataJSON().command !== 'codex_gui_connect') { await route.fallback(); return; }
    await route.fulfill({ json: { ok: true, result: completed ? [] : [approval] } });
  });
  if (mode === 'remote') {
    // Supply only the transport boundary. The test uses the real retained workspace and chat controller.
    await page.route('**/remote/desktopChatConnection.ts*', route => route.fulfill({ contentType: 'text/javascript',
      body: `import { demoComposer } from '/e2e/demo-composer.ts';
        import { demoHistoryDelta } from '/e2e/demo-history.ts';
        import { demoGuiTools } from '/e2e/demo-gui-tools.ts';
        import { demoGuiAccounts } from '/e2e/demo-gui-accounts.ts';
        export function desktopChatConnection(_identity, _id, events) {
        const thread = ${JSON.stringify(task)};
        return { start() { events.mode('direct'); queueMicrotask(events.ready); }, stop() {},
          async request(method, body) {
            if (method === 'connect') return {protocolVersion:1, approvals:${JSON.stringify(completed ? [] : [approval])}};
            if (body?.operation === 'syncHistory') return demoHistoryDelta(thread, body);
            if (body?.operation === 'list') return {data:[thread],nextCursor:null,
              sidebar:{revision:1,threads:{},readState:${JSON.stringify(completed ? {report:{unread:true,turnId:'turn'}} : {})}}};
            if (body?.operation === 'petReplyRead') return {turnId:body.turnId,text:${JSON.stringify(followUp)}};
            if (body?.operation === 'petReplySend') {
              await fetch('/__test_pet_reply', {method:'POST',body:JSON.stringify(body)}); return true;
            }
            if (['read','resume'].includes(body?.operation)) return {thread};
            if (body?.operation === 'queueRead') return {revision:0,threads:{}};
            if (body?.operation === 'guiAccountsRead') return demoGuiAccounts(body);
            if (body?.operation === 'models') return {data:demoComposer().models,composer:demoComposer()};
            if (body?.operation?.startsWith('gui')) return demoGuiTools(body);
            if (body?.operation === 'cliGui' && body.request.action === 'status') return {status:'ready'};
            return {data:[],nextCursor:null};
          } };
      }` }));
  }
}

async function openOtherWorkspace(page: Page, mode: Mode) {
  await page.setViewportSize({ width: 1232, height: 810 });
  await page.goto('/e2e/task-pet-harness.html?' + mode);
  const workspace = mode === 'remote' ? page.locator('.gui-remote-workspace') : page.locator('main');
  await expect(workspace.getByRole('button', { name: /核对发布清单/ }).first()).toBeVisible({ timeout: 25_000 });
  if (mode === 'remote') {
    await workspace.getByRole('button', { name: /Office/, expanded: false }).first().click();
    await page.getByRole('menuitemradio', { name: /本地/ }).click();
    await expect(workspace).toBeHidden();
  } else {
    await workspace.getByRole('button', { name: /检查桌面构建/ }).first().click();
  }
  return workspace;
}

const openSettings = (page: Page) => page.locator('#fixture-settings')
  .evaluate((button: HTMLButtonElement) => button.click());

async function enablePet(page: Page, mode: Mode, modules: string[]) {
  await openSettings(page);
  const toggle = page.getByRole('switch', { name: /宠物/ });
  await expect(toggle).not.toBeChecked();
  const settings = page.locator('.settings-card:visible');
  if (mode === 'local') await settings.screenshot({ path: resolve(screenshots, 'desktop-settings-off.png') });
  expect(await page.evaluate(() => window.petWindowFixture.open)).toBe(false);
  expect(modules.some(url => /TaskPetHost\.tsx|PetPortrait\.tsx|companionPet\.css|PetStatusBubble|PetUsageView|usageSource/i
    .test(url)))
    .toBe(false);
  const coldRequests = modules.slice();
  await toggle.click();
  await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(true);
  if (mode === 'local') await settings.screenshot({ path: resolve(screenshots, 'desktop-settings-on.png') });
  return { toggle, coldRequests };
}

async function checkTaskList(page: Page, pet: Page) {
  await pet.locator('.companion-pet-trigger').click();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
  await pet.setViewportSize({ width: 328, height: 556 });
  await expect(pet.getByRole('dialog').getByRole('button', { name: /检查桌面构建/ })).toBeVisible();
  await pet.screenshot({ path: resolve(screenshots, 'desktop-pet-task-list.png'), omitBackground: true });
  await page.evaluate(() => {
    localStorage.setItem('codex-switch:global-font-size', '21');
    localStorage.setItem('codex-switch:theme-mode', 'dark');
  });
  await expect(pet.locator('html')).toHaveCSS('font-size', '18px');
  await expect(pet.locator('html')).toHaveAttribute('data-theme', 'dark');
  await pet.screenshot({ path: resolve(screenshots, 'desktop-pet-dark-large.png'), omitBackground: true });
}

async function verifyPetSize(page: Page, pet: Page, mode: Mode) {
  const trigger = pet.locator('.companion-pet-trigger');
  const sizeOption = (size: number) => page.getByRole('radio', { name: `${size}%`, exact: true });
  await expect(sizeOption(150)).toBeChecked();
  await expect(trigger.locator('.companion-pet-artwork')).toHaveCSS('width', '105px');
  await page.getByRole('radiogroup', { name: '大小' }).getByText('200%', { exact: true }).click();
  await expect(sizeOption(200)).toBeChecked();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(210);
  await expect(trigger.locator('.companion-pet-artwork')).toHaveCSS('width', '140px');
  await pet.setViewportSize({ width: 210, height: 308 });
  if (mode === 'remote') return;
  await page.getByRole('button', { name: '预览动作' }).click();
  const preview = page.locator('.companion-pet-preview');
  await expect(preview).toBeVisible();
  await expect(preview).not.toHaveAttribute('data-status', 'idle', { timeout: 6500 });
  await preview.locator('.ant-select-selector').click();
  await page.locator('.ant-select-item-option').getByText('工作中', { exact: true }).click();
  await expect(preview).toHaveAttribute('data-status', 'running');
  await expect(preview.locator('.companion-pet-status')).toHaveText('工作中');
  await expect(page.getByRole('switch', { name: '自动轮播' })).not.toBeChecked();
  await page.locator('.settings-card:visible').screenshot({ path: resolve(screenshots, 'desktop-size-preview.png') });
  await page.getByRole('button', { name: '预览动作' }).click();
}

async function expectCreditBesideTitle(tray: Locator) {
  const credit = await tray.locator('.companion-pet-reset-credits').boundingBox();
  const title = await tray.locator('.companion-pet-usage-title strong').boundingBox();
  if (!title || !credit) throw new Error('Expected the usage title and reset credits to be visible');
  const gap = credit.x - (title.x + title.width);
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(4);
  expect(Math.abs(credit.y + credit.height / 2 - title.y - title.height / 2)).toBeLessThan(1);
}

async function verifySingleQuota(page: Page, pet: Page, mode: Mode) {
  const tray = pet.locator('.companion-pet-usage-tray');
  await pet.setViewportSize({ width: 210, height: 308 });
  await expect(tray.locator('.companion-pet-usage-metric')).toHaveCount(1);
  await expectCreditBesideTitle(tray);
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-single-quota.png`), omitBackground: true });
  await page.evaluate(() => localStorage.setItem('codex-switch:global-font-size', '24'));
  await expect.poll(() => pet.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize)))
    .toBeGreaterThan(20);
  await expectCreditBesideTitle(tray);
  expect(await tray.evaluate(node => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1);
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-single-quota-large.png`), omitBackground: true });
  await page.evaluate(() => localStorage.setItem('codex-switch:global-font-size', '14'));
}

async function verifyUsage(page: Page, pet: Page, mode: Mode) {
  const tray = pet.locator('.companion-pet-usage-tray');
  await expect(tray).toContainText('82%');
  await expect(tray).toContainText('66%');
  await expect(tray.getByRole('img', { name: '2重置卡' })).toHaveText('2');
  const centers = await tray.locator('.companion-pet-usage-heading strong, .companion-pet-usage-heading small').evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect();
    return rect.top + rect.height / 2;
  }));
  expect(Math.max(...centers) - Math.min(...centers)).toBeLessThan(1);
  await expectCreditBesideTitle(tray);
  expect(await tray.evaluate(card => card.clientHeight)).toBeLessThan(56);
  for (const metric of await tray.locator('.companion-pet-usage-metric').all()) {
    const label = await metric.locator('small').boundingBox();
    const value = await metric.locator('strong').boundingBox();
    expect(label && value && label.x + label.width <= value.x && value.y < label.y + label.height
      && label.y < value.y + value.height).toBeTruthy();
  }
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-usage.png`), omitBackground: true });
  await tray.click();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
  await pet.setViewportSize({ width: 328, height: 556 });
  const details = pet.getByRole('dialog', { name: '数据详情' });
  await expect(details.getByText('主用量剩余')).toBeVisible();
  await expect(details.getByText('34%', { exact: true })).toBeVisible();
  await expect(details.getByText('剩余重置')).toBeVisible();
  await expect(details.getByText('2', { exact: true })).toBeVisible();
  expect(await details.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-usage-details.png`), omitBackground: true });
  await page.evaluate(() => localStorage.setItem('codex-switch:global-font-size', '24'));
  await expect.poll(() => pet.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize))).toBeGreaterThan(20);
  expect(await details.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-usage-details-large.png`), omitBackground: true });
  await page.evaluate(() => localStorage.setItem('codex-switch:global-font-size', '14'));
  await details.getByRole('button', { name: '刷新' }).click();
  await expect(tray).toContainText('77%');
  await expect(details.locator('dl > div')).toHaveCount(5);
  await details.getByRole('button', { name: '关闭' }).click();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(210);
  await verifySingleQuota(page, pet, mode);
  const usageToggle = page.getByRole('switch', { name: '数据卡片' });
  const portrait = pet.locator('.companion-pet-trigger');
  await portrait.click({ button: 'right' });
  const pin = pet.getByRole('menuitemcheckbox', { name: '数据卡片' });
  await expect(pin).toBeChecked();
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-pin-menu.png`), omitBackground: true });
  await pin.click();
  await expect(usageToggle).not.toBeChecked();
  await expect(tray).toHaveCount(0);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(166);
  await pet.setViewportSize({ width: 166, height: 224 });
  await expect(details).toHaveCount(0);
  await usageToggle.click();
  await expect(tray).toBeVisible();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(210);
  await pet.setViewportSize({ width: 210, height: 308 });
}

async function verifyWorkingAnimation(pet: Page) {
  const portrait = pet.locator('.companion-pet-sprite[data-appearance="builtin"]');
  const first = await portrait.evaluate(element => getComputedStyle(element).backgroundPositionX);
  await expect.poll(() => portrait.evaluate(element => getComputedStyle(element).backgroundPositionX)).not.toBe(first);
  const folder = process.env.TASK_PET_CAPTURE_MOVEMENT;
  if (!folder) return;
  await mkdir(folder, { recursive: true });
  const frames = await portrait.evaluate(element => {
    const timing = getComputedStyle(element).animationTimingFunction;
    return Number(timing.match(/steps\((\d+)/)?.[1]);
  });
  expect(frames).toBeGreaterThan(1);
  for (let index = 0; index < frames; index++) {
    await portrait.evaluate((element, { index, frames }) => {
      const animation = element.getAnimations()[0];
      animation.pause();
      const duration = Number(animation.effect?.getComputedTiming().duration);
      animation.currentTime = (index + 0.5) * duration / frames;
    }, { frames, index });
    await pet.screenshot({ path: resolve(folder, `frame${index}.png`), omitBackground: true });
  }
  await portrait.evaluate(element => element.getAnimations()[0].play());
}

async function verifyBuiltinAppearances(page: Page, pet: Page, mode: Mode) {
  const group = page.getByRole('radiogroup', { name: '外观' });
  const sprite = pet.locator('.companion-pet-sprite');
  await expect(group.getByRole('radio', { name: '白龙娘', exact: true })).toBeChecked();
  await expect(sprite).toHaveCSS('background-image', /gpt-dragon.*\.webp/);
  await group.getByText('鲸鱼娘', { exact: true }).click();
  await expect(sprite).toHaveCSS('background-image', /deepseek-whale.*\.webp/);
  await pet.reload();
  await expect(sprite).toHaveCSS('background-image', /deepseek-whale.*\.webp/);
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-whale.png`), omitBackground: true });
  await group.getByText('大小姐', { exact: true }).click();
  await pet.reload();
  await expect(sprite).toHaveAttribute('data-builtin', 'claude');
  await expect(sprite).toHaveCSS('background-size', '800% 900%');
  await expect(sprite).toHaveCSS('background-image', /claude.*\.webp/);
  await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-claude.png`), omitBackground: true });
  await group.screenshot({ path: resolve(screenshots, `desktop-${mode}-claude-selection.png`) });
  await group.getByText('白龙娘', { exact: true }).click();
  await expect(sprite).toHaveCSS('background-image', /gpt-dragon.*\.webp/);
}

async function importRealPetPack(page: Page) {
  const folder = process.env.TASK_PET_TEST_PACK;
  if (!folder) return false;
  const manifest = resolve(folder, 'pet.json');
  const info = JSON.parse(await readFile(manifest, 'utf8')) as { displayName: string; spritesheetPath: string };
  await page.locator('.settings-card:visible input[type=file][accept]').setInputFiles([
    manifest, resolve(folder, info.spritesheetPath),
  ]);
  await expect(page.getByText(info.displayName, { exact: true })).toBeVisible();
  return true;
}

const usageModes = [
  { mode: 'noCredits', tray: ['82%', '66%'], details: ['剩余重置', '0'] },
  { mode: 'provider', tray: ['测试服务商', '24.50 USD', '120K'],
    details: ['gpt-5-codex', '无限额度 · 24.50 USD', '1.8M'] },
  { mode: 'concurrent', tray: ['并发汇总', '160K'],
    details: ['今日总 Token 消耗', '160K', '今日总预估成本', '并发账户数'] },
  { mode: 'average', tray: ['全部平均', '72%', '55%'],
    details: ['72% · 2/3', '45% · 3/3', '部分数据未更新'] },
] as const;

test('renders provider, concurrent and average usage independently in the desktop companion', async ({ page, context }) => {
  test.slow();
  await mkdir(screenshots, { recursive: true });
  await context.addInitScript(installPetWindowFixture);
  await mockTasks(page, 'local');
  await page.goto('/e2e/task-pet-harness.html?local');
  await openSettings(page);
  await page.getByRole('switch', { name: /宠物/ }).click();
  await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(true);
  await page.getByRole('radiogroup', { name: '大小' }).getByText('200%', { exact: true }).click();
  await importRealPetPack(page);
  const pet = await context.newPage();
  for (const fixture of usageModes) {
    await pet.setViewportSize({ width: 210, height: 308 });
    await pet.goto(`/task-pet.html?usageMode=${fixture.mode}#task-pet`);
    const tray = pet.locator('.companion-pet-usage-tray');
    for (const item of fixture.tray) await expect(tray).toContainText(item);
    await expect(tray.locator('.companion-pet-reset-credits')).toHaveCount(0);
    await pet.screenshot({ path: resolve(screenshots, `desktop-${fixture.mode}-usage.png`), omitBackground: true });
    await tray.click();
    await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
    await pet.setViewportSize({ width: 328, height: 556 });
    const details = pet.getByRole('dialog', { name: '数据详情' });
    for (const item of fixture.details) await expect(details).toContainText(item);
    expect(await details.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
    if (fixture.mode === 'concurrent') {
      await expect(details.getByText('2', { exact: true })).toBeVisible();
      await expect(details.locator('dd').nth(1)).toHaveText(/\d+\.\d+ USD/);
    }
    if (fixture.mode === 'average') await expect(details.getByText('距离重置')).toHaveCount(0);
    await pet.screenshot({ path: resolve(screenshots, `desktop-${fixture.mode}-usage-details.png`), omitBackground: true });
    if (fixture.mode === 'provider') {
      await page.evaluate(() => {
        localStorage.setItem('codex-switch:global-font-size', '21');
        localStorage.setItem('codex-switch:theme-mode', 'dark');
      });
      await expect(pet.locator('html')).toHaveCSS('font-size', '18px');
      await expect(pet.locator('html')).toHaveAttribute('data-theme', 'dark');
      await pet.screenshot({ path: resolve(screenshots, 'desktop-provider-usage-dark-large.png'), omitBackground: true });
      const total = details.locator('dd').last();
      expect(await details.evaluate(panel => panel.scrollHeight - panel.clientHeight)).toBeLessThanOrEqual(1);
      await expect(total).toBeInViewport();
      await page.evaluate(() => {
        localStorage.setItem('codex-switch:global-font-size', '14');
        localStorage.setItem('codex-switch:theme-mode', 'light');
      });
    }
    await details.getByRole('button', { name: '关闭' }).click();
  }
  await pet.close();
});

async function loadedPetArtwork(pet: Page) {
  const portrait = pet.locator('.companion-pet-sprite[data-appearance="builtin"]');
  await expect(portrait).toBeVisible();
  return portrait.evaluate(async element => {
    const bitmap = new Image();
    bitmap.src = getComputedStyle(element).backgroundImage.slice(5, -2);
    await bitmap.decode();
    return bitmap.src;
  });
}

async function verifyWindowReminder(page: Page, pet: Page, mode: Mode) {
  const enabled = page.getByRole('switch', { name: '时间提醒' });
  await enabled.click();
  const interval = page.getByRole('spinbutton', { name: '间隔分钟' });
  const message = '起来站一站，喝口水吧！';
  await page.getByRole('textbox', { name: '消息内容' }).fill(message);
  const folder = resolve(screenshots, `desktop-${mode}-reminder`);
  await page.locator('.settings-card:visible').screenshot({ path: folder + '-window-settings.png' });
  const started = Date.now();
  await interval.fill('1');
  await interval.blur();
  const reminder = pet.locator('.companion-pet-reminder');
  const bell = pet.locator('button.companion-pet-reminder-bell');
  await expect(reminder).toBeVisible({ timeout: 75_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(59_000);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
  const { width, height } = await pet.evaluate(() => window.petWindowFixture);
  await pet.setViewportSize({ width, height });
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await expect(reminder.getByRole('status')).toHaveText(message);
  await expect(pet.locator('.companion-pet-status')).toBeVisible();
  await pet.screenshot({ path: folder + '-window-due.png', omitBackground: true });
  await expect(bell).toBeVisible({ timeout: 35_000 });
  expect(Date.now() - started).toBeGreaterThanOrEqual(89_000);
  await expect(reminder).toHaveCount(0);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBeLessThan(328);
  const compact = await pet.evaluate(() => window.petWindowFixture);
  await pet.setViewportSize({ width: compact.width, height: compact.height });
  await expect(bell).toBeInViewport({ ratio: 1 });
  await pet.screenshot({ path: folder + '-window-bell.png', omitBackground: true });
  await bell.hover();
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBe(328);
  await pet.setViewportSize({ width, height });
  // The native window expands from the bottom right. Reposition the browser pointer at the same screen point.
  await bell.hover();
  await expect(reminder).toContainText(message);
  await expect(reminder).toBeInViewport({ ratio: 1 });
  await pet.screenshot({ path: folder + '-window-hover.png', omitBackground: true });
  await pet.mouse.move(1, 1);
  await expect(reminder).toHaveCount(0);
  await expect(bell).toBeVisible();
  await enabled.click();
  await expect(bell).toHaveCount(0);
  await expect(reminder).toHaveCount(0);
  await expect.poll(() => pet.evaluate(() => window.petWindowFixture.width)).toBeLessThan(328);
}

for (const mode of ['local', 'remote'] as const) {
  test(`menu and shortcut control the same pet switch in ${mode} mode`, async ({ page, context }) => {
    test.setTimeout(240_000);
    await context.addInitScript(installPetWindowFixture);
    await mockTasks(page, mode);
    await page.goto('/e2e/task-pet-harness.html?' + mode, { waitUntil: 'domcontentloaded' });
    if (mode === 'remote') await expect(page.locator('.gui-remote-workspace')).toBeVisible();
    await openSettings(page);
    const toggle = page.getByRole('switch', { name: '显示宠物' });
    const shortcut = () => page.evaluate(() => {
      const events = new BroadcastChannel('task-pet-window-fixture');
      events.postMessage({ target: 'main', event: 'task-pet-toggle-visibility' });
      events.close();
    });
    await expect(toggle).not.toBeChecked();
    await shortcut();
    await expect(toggle).toBeChecked();
    await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(true);
    const dataCard = page.getByRole('switch', { name: '数据卡片', exact: true });
    if (mode === 'local') await dataCard.click();
    const pet = await context.newPage();
    await pet.setViewportSize({ width: 240, height: 412 });
    await pet.goto('/task-pet.html#task-pet');
    const portrait = pet.locator('.companion-pet-trigger');
    const showPet = pet.getByRole('menuitemcheckbox', { name: '显示宠物', exact: true });
    await expect(portrait).toBeVisible();
    await verifyWindowReminder(page, pet, mode);
    if (mode === 'remote') {
      const bounds = (await portrait.boundingBox())!;
      const touch = await context.newCDPSession(pet);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart',
        touchPoints: [{ x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 }] });
      await expect(showPet).toBeVisible();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    } else {
      await portrait.click({ button: 'right' });
    }
    await expect(showPet).toBeChecked();
    await expect(pet.getByRole('menuitemcheckbox', { name: '数据卡片' })).toBeChecked({ checked: mode === 'remote' });
    await loadedPetArtwork(pet);
    await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-visibility-menu.png`), omitBackground: true });
    await showPet.click();
    await expect(toggle).not.toBeChecked();
    await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(false);
    await page.reload();
    await openSettings(page);
    await expect(toggle).not.toBeChecked();
    await page.locator('.settings-card:visible').screenshot({ path: resolve(screenshots, `desktop-${mode}-hidden.png`) });
    await shortcut();
    await expect(toggle).toBeChecked();
    await expect(dataCard).toBeChecked({ checked: mode === 'remote' });
    await shortcut();
    await expect(toggle).not.toBeChecked();
  });

  test(`sends a completed ${mode} task suggestion from the pet without opening the task`, async ({ page, context }) => {
    test.slow();
    await context.addInitScript(installPetWindowFixture);
    if (mode === 'local') await page.addInitScript(() => localStorage.setItem('codex-switch:gui',
      JSON.stringify({ threadReadState: { report: { turnId: 'turn', unread: true } } })));
    await mockTasks(page, mode, true);
    const sent: Array<{ threadId: string; text: string }> = [];
    await page.route('**/__test_pet_reply', async route => {
      sent.push(JSON.parse(route.request().postData()!));
      await route.fulfill({ json: true });
    });
    await page.route('**/__codex_switch__/api/invoke', async route => {
      const { command, args } = route.request().postDataJSON();
      const request = args.request;
      if (command === 'codex_gui_request' && request.operation === 'suggestNextPrompt') {
        await route.fulfill({ json: { ok: true, result: { data: { suggestion: followUp } } } }); return;
      }
      if (command === 'codex_gui_request' && request.operation === 'sendBatch') {
        sent.push({ threadId: request.threadId, text: request.messages[0].text });
        await route.fulfill({ json: { ok: true, result: { data: { turn: { id: 'next', status: 'inProgress', items: [] } } } } });
        return;
      }
      await route.fallback();
    });
    await openOtherWorkspace(page, mode);
    await openSettings(page);
    await page.getByRole('switch', { name: /宠物/ }).click();
    await importRealPetPack(page);
    const pet = await context.newPage();
    await pet.setViewportSize({ width: 328, height: 556 });
    await pet.goto('/task-pet.html#task-pet');
    const button = pet.locator('.companion-pet-send');
    await expect(button).toHaveText(followUp);
    await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-followup.png`), omitBackground: true });
    await button.evaluate(element => { (element as HTMLButtonElement).click(); (element as HTMLButtonElement).click(); });
    await expect.poll(() => sent.length).toBe(1);
    expect(sent[0]).toMatchObject({ threadId: thread.id, text: followUp });
    await expect(button).toHaveCount(0);
    await expect(page.locator('.settings-card:visible').first()).toBeVisible();
    expect(await page.evaluate(() => window.petWindowFixture.focused)).toBe(false);
    await pet.close();
  });
  test(`keeps the desktop pet unloaded until enabled and returns to its ${mode} task`, async ({ page, context }) => {
    test.slow();
    await mkdir(screenshots, { recursive: true });
    await context.addInitScript(installPetWindowFixture);
    await mockTasks(page, mode);
    const modules: string[] = [];
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => modules.push(request.url()));
    const workspace = await openOtherWorkspace(page, mode);
    const { toggle, coldRequests } = await enablePet(page, mode, modules);
    const pet = await context.newPage();
    await pet.setViewportSize({ width: 210, height: 270 });
    await pet.goto('/task-pet.html#task-pet');
    const trigger = pet.locator('.companion-pet-trigger');
    await expect(trigger).toHaveAttribute('aria-label', /待处理/);
    await expect(trigger.locator('.companion-pet-status')).toHaveText('1 项待处理');
    await verifyPetSize(page, pet, mode);
    await verifyBuiltinAppearances(page, pet, mode);
    await verifyUsage(page, pet, mode);
    const artworkUrl = await loadedPetArtwork(pet);
    expect(coldRequests).not.toContain(artworkUrl);
    await pet.screenshot({ path: resolve(screenshots, `desktop-${mode}-pet.png`), omitBackground: true });
    await trigger.click();
    await expect.poll(() => pet.evaluate(() => window.petWindowFixture.focused)).toBe(true);
    await expect(workspace.locator('strong,h2').filter({ hasText: thread.name! }).first()).toBeVisible();
    await page.screenshot({ path: resolve(screenshots, `desktop-${mode}-task.png`) });
    await workspace.getByRole('radio', { name: /预览版/ }).check();
    if (mode === 'local') await workspace.getByRole('textbox', { name: '这次更新先发到哪个渠道？' }).press('Enter');
    else await workspace.getByRole('button', { name: /提交回答/ }).click();
    await expect(trigger).toHaveAttribute('aria-label', /进行中/);
    await expect(trigger.locator('.companion-pet-status')).toHaveText('工作中');
    if (mode === 'local') {
      await verifyWorkingAnimation(pet);
      await checkTaskList(page, pet);
    } else {
      // A restored main WebView reconnects and reports the fixture's pending request to the existing pet.
      await page.reload();
      await expect(trigger).toHaveAttribute('aria-label', /待处理/);
    }
    await openSettings(page);
    await toggle.click();
    await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(false);
    await toggle.click();
    await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(true);
    await toggle.click();
    await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(false);
    expect(errors).toEqual([]);
  });
}

test('keeps an imported desktop skin across windows and reloads', async ({ page, context }) => {
  test.slow();
  await mkdir(screenshots, { recursive: true });
  await context.addInitScript(installPetWindowFixture);
  await mockTasks(page, 'local');
  await page.goto('/e2e/task-pet-harness.html?local');
  await openSettings(page);
  const toggle = page.getByRole('switch', { name: /宠物/ });
  await toggle.click();
  const skinFiles = page.locator('.settings-card:visible input[type=file][accept]');
  if (!await importRealPetPack(page)) {
    const png = await page.evaluate(() => {
      const atlas = document.createElement('canvas');
      atlas.width = 1536; atlas.height = 1872;
      const drawing = atlas.getContext('2d')!;
      drawing.fillStyle = '#5b8dbb';
      for (let row = 0; row < 9; row++) for (let col = 0; col < 8; col++) {
        drawing.beginPath(); drawing.arc(col * 192 + 96, row * 208 + 104, 60, 0, Math.PI * 2); drawing.fill();
      }
      return atlas.toDataURL('image/png').split(',')[1];
    });
    await skinFiles.setInputFiles([
      { name: 'pet.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({
        id: 'custom-dot', displayName: 'Blue dot', spritesheetPath: 'atlas.png', spriteVersionNumber: 1,
      })) },
      { name: 'atlas.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') },
    ]);
    await expect(page.getByText('Blue dot')).toBeVisible();
  }
  const pet = await context.newPage();
  const assets: string[] = [];
  pet.on('request', request => { if (request.resourceType() === 'image') assets.push(request.url()); });
  await pet.setViewportSize({ width: 210, height: 270 });
  await pet.goto('/task-pet.html#task-pet');
  const portrait = pet.locator('.companion-pet-sprite[data-appearance="imported"]');
  await expect(portrait).toHaveCSS('background-image', /^url\("blob:/);
  await pet.reload();
  await expect(portrait).toHaveCSS('background-image', /^url\("blob:/);
  await pet.screenshot({ path: resolve(screenshots, 'desktop-imported-pet.png'), omitBackground: true });
  expect(assets.filter(url => /^https?:/.test(url))).toEqual([]);
  const reset = page.getByRole('button', { name: '恢复默认外观' });
  await reset.focus();
  await reset.press('Enter');
  await expect(page.getByRole('button', { name: '导入文件夹' })).toBeFocused();
  await expect(pet.locator('.companion-pet-sprite[data-appearance="builtin"]')).toBeVisible();
  await toggle.click();
  await expect.poll(() => page.evaluate(() => window.petWindowFixture.open)).toBe(false);
  await pet.close();
  await page.reload();
  await openSettings(page);
  await expect(toggle).not.toBeChecked();
  expect(await page.evaluate(() => window.petWindowFixture.open)).toBe(false);
});
