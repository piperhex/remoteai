import { expect, test, type Locator, type Page } from '@playwright/test';
import { resolve } from 'node:path';
import { clientMessages, testText } from '../../../scripts/i18n-fixture.mjs';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { localBackend, nativeShell } from './cli-gui-support';
import { longPress } from './project-browser-touch';

const label = 'CTU出入库工作台';
const path = 'C:\\Users\\ZH\\Desktop\\' + label;
const next = path + '\\库存管理';
const shortName = '库存工作台';
const longPath = 'D:\\' + '工程归档\\历史版本\\'.repeat(110) + '版本管理';
const conflictPath = 'D:\\项目\\业务系统';
const transparent = 'rgba(0, 0, 0, 0)';
const rows = [
  { id: 'test', name: '测试', cwd: path, preview: '', updatedAt: 101 },
  { id: 'recent', name: '澄清测试需求', cwd: '', preview: '', updatedAt: 99 },
  ...Array.from({ length: 9 }, (_, i) => ({
    id: 'example-' + i, name: '需求评审 ' + (i + 1), cwd: conflictPath, preview: '', updatedAt: 90 - i,
  })),
  { id: 'long', name: '历史版本整理', cwd: longPath, preview: '', updatedAt: 11 },
];

function listing(directory: string) {
  const folders = directory === path ? ['库存管理', '入库记录', '配置', '文档', '项目计划'] : [];
  const entries = folders.map(name => ({ name, path: directory + '\\' + name, directory: true }));
  if (!directory) entries.push({ name: 'C:\\', path: 'C:\\', directory: true });
  return { directory, entries, parent: directory === next ? path : null, truncated: false };
}

async function setup(page: Page, mode: string, dark: boolean, large: boolean) {
  await localBackend(page, false, { codexReady: true, threads: rows });
  if (mode !== 'web') await nativeShell(page);
  await page.route('**/__codex_switch__/api/invoke', async (route, request) => {
    const { command, args } = request.postDataJSON();
    if (command !== 'codex_gui_request') return route.fallback();
    const body = args.request;
    const respond = (data: unknown) => route.fulfill({ json: { ok: true, result: { data } } });
    if (body.operation === 'projectThreadIndex') return respond(body.archived ? [] : rows);
    if (body.operation === 'groupThreadSummaries') return respond(rows.filter(row => body.threadIds.includes(row.id)));
    if (body.operation === 'projectDirectories') return respond(listing(body.directory));
    return route.fallback();
  });
  await page.setViewportSize(large ? { width: 900, height: 660 } : { width: 1220, height: 780 });
  const options = '&mode=' + mode + (dark ? '&dark' : '') + (large ? '&large' : '');
  await page.goto('/e2e/directory-sync-harness.html?projects' + options, { waitUntil: 'domcontentloaded' });
  const project = page.locator('section[aria-label="' + label + '"]');
  const button = project.locator('button[aria-expanded]').first();
  await expect(button).toBeVisible({ timeout: 30000 });
  await expect(project.getByText('测试', { exact: true })).toBeVisible();
  return { button, project };
}

const byName = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const cardFor = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const saveButton = (page: Page) => byName(page, '保存');
function capture(page: Page, name: string) {
  return page.screenshot({ path: resolve('../../.codex-tmp/project-hover', name + '.png'),
    animations: 'disabled', caret: 'initial', style: 'input { caret-animation: manual; }' });
}

async function scrollToEnd(page: Page, viewport: Locator) {
  const details = await viewport.evaluate(element => ({
    scrollbar: getComputedStyle(element, '::-webkit-scrollbar').width,
    color: getComputedStyle(element).scrollbarColor,
    buttons: getComputedStyle(element, '::-webkit-scrollbar-button').display,
    overflow: element.scrollHeight > element.clientHeight,
    fits: element.scrollWidth <= element.clientWidth,
    flushRight: Math.abs(element.getBoundingClientRect().right
      - element.parentElement!.getBoundingClientRect().right) <= 1,
  }));
  expect(details).toEqual({ scrollbar: '8px', color: 'auto', buttons: 'none',
    overflow: true, fits: true, flushRight: true });
  await viewport.hover();
  await page.mouse.wheel(0, 10000);
  await expect.poll(() => viewport.evaluate(node => node.scrollHeight - node.clientHeight - node.scrollTop))
    .toBeLessThanOrEqual(1);
}

async function checkLongFolder(page: Page, variant: string) {
  const button = page.locator('section[aria-label="版本管理"] button[aria-expanded]').first();
  await button.scrollIntoViewIfNeeded();
  await button.hover();
  const card = cardFor(page, '版本管理');
  await expect(card.getByText(longPath)).toBeVisible();
  await expect(card).toBeInViewport({ ratio: .99 });
  await expect(byName(page, '编辑项目')).toBeInViewport({ ratio: 1 });
  await scrollToEnd(page, card.getByText(longPath).locator('..'));
  await expect(card.getByText('1 次聊天')).toBeInViewport({ ratio: 1 });
  await expect(byName(page, '编辑项目')).toBeInViewport({ ratio: 1 });
  await capture(page, variant + '-long-hover');
  await byName(page, '编辑项目').click();
  const editor = page.getByRole('dialog', { name: '编辑项目' });
  await expect(editor.getByRole('textbox')).toBeFocused();
  await scrollToEnd(page, editor.getByText(longPath).locator('../..'));
  await expect(saveButton(page)).toBeInViewport({ ratio: 1 });
  await capture(page, variant + '-long-edit');
  await page.keyboard.press('Escape');
  await expect(editor).toBeHidden();
}

async function openEditor(page: Page, button: Locator, variant: string) {
  const card = cardFor(page, label);
  await button.hover();
  await expect(card.getByText('1 次聊天')).toBeVisible();
  await expect(card.getByText(path)).toBeVisible();
  await expect(card).toBeInViewport({ ratio: 1 });
  expect(await card.getByText(path).locator('..').evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
  const edge = await button.evaluate(target => target.closest('aside')!.getBoundingClientRect().right);
  expect((await card.boundingBox())!.x).toBeCloseTo(edge + 8, 0);
  const edit = byName(page, '编辑项目');
  await expect(edit).toHaveCSS('caret-color', transparent);
  await capture(page, variant + '-hover');
  const target = (await edit.boundingBox())!;
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 40 });
  await expect(card).toBeVisible();
  await edit.click();
  await expect(card).toBeHidden();
  const name = page.getByRole('textbox', { name: '项目名称' });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue(label);
  await expect(name).not.toHaveCSS('caret-color', transparent);
  await name.press('End');
  await capture(page, variant + '-edit');
  return name;
}

async function verifyRenameAndRemoval(page: Page, mode: string) {
  const input = page.getByRole('textbox', { name: '项目名称' });
  await input.fill(shortName);
  await input.press('Enter');
  const renamed = page.locator('section[aria-label="' + shortName + '"]');
  await expect(renamed.getByLabel('已置顶')).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(renamed.getByLabel('已置顶')).toBeVisible({ timeout: 30000 });
  await renamed.locator('button[aria-expanded]').first().hover();
  await expect(cardFor(page, shortName).getByText(path)).toBeVisible();
  await capture(page, mode + '-renamed');
  await byName(page, '编辑项目').click();
  await expect(input).toHaveValue(shortName);
  await byName(page, mode === 'local' ? '移除本地项目' : '移除项目').click();
  const confirmation = page.getByRole('dialog', { name: '移除这个项目？' });
  await confirmation.getByRole('button', { name: '移除项目', exact: true }).click();
  await expect(renamed).toHaveCount(0);
  await expect(page.locator('section[aria-label="最近"]').getByText('测试', { exact: true })).toBeVisible();
  await capture(page, mode + '-removed');
}

test.use({ hasTouch: true, deviceScaleFactor: 1.5,
  launchOptions: testBrowserLaunchOptions({ ignoreDefaultArgs: ['--hide-scrollbars'],
    args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

for (const mode of ['local', 'remote', 'web']) {
  for (const dark of [false, true]) for (const large of [false, true]) {
    const variant = mode + '-' + (dark ? 'dark' : 'light') + (large ? '-20' : '-14');
    test(variant + ' previews a project and edits one folder through the host explorer', async ({ page }) => {
      test.setTimeout(100000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      const { button, project } = await setup(page, mode, dark, large);
      const name = await openEditor(page, button, variant);
      await name.fill('   ');
      await expect(saveButton(page)).toBeDisabled();
      await name.fill(shortName);
      await byName(page, '替换文件夹').click();
      const browser = page.getByRole('dialog', { name: '选择源文件夹' });
      await browser.getByRole('option', { name: /库存管理/ }).click();
      await expect(browser.locator('.pe-footer input')).toHaveValue(next);
      await capture(page, variant + '-browse');
      await byName(page, '选择文件夹').click();
      await expect(browser).toBeHidden();
      await expect(name).toHaveValue(shortName);
      await expect(page.getByText(next, { exact: true })).toBeVisible();
      await expect(project).toBeVisible();
      await capture(page, variant + '-replacement');
      await saveButton(page).click();
      const updated = page.locator('section[aria-label="' + shortName + '"]');
      await expect(updated.getByText('测试', { exact: true })).toBeVisible();
      if (!large && !dark) {
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(updated.getByText('测试', { exact: true })).toBeVisible({ timeout: 30_000 });
      }
      await expect(project).toHaveCount(0);
      await updated.locator('button[aria-expanded]').first().hover();
      await expect(cardFor(page, shortName).getByText(next)).toBeVisible();
      await capture(page, variant + '-saved');
      await checkLongFolder(page, variant);
      expect(errors).toEqual([]);
    });
  }

  test(mode + ' localizes the hover card and keeps unsaved edits during language changes', async ({ page }) => {
    test.setTimeout(100000);
    const { button } = await setup(page, mode, false, true);
    const languages = ['en', 'ja', 'ru', 'zh'] as const;
    const url = '/@fs/' + resolve('../../shared/localization/interfaceLanguage.ts').replaceAll('\\', '/');
    const change = (language: string) => page.evaluate(async ({ url, language }) => {
      const { setInterfaceLanguage } = await import(url);
      setInterfaceLanguage(language);
    }, { url, language });
    await button.hover();
    const card = cardFor(page, label);
    await expect(card).toBeVisible();
    await page.getByRole('textbox').first().dispatchEvent('scroll', { bubbles: false });
    await expect(card).toBeVisible();
    for (const lang of languages) {
      // Translated sidebar controls can wrap, moving the heading away from a stationary pointer.
      await page.mouse.move(12, 12);
      await change(lang);
      await button.hover();
      const forms = clientMessages(lang)['client.projectActions.chatCount'];
      await expect(card.getByText((forms.one ?? forms.other).replace('{count}', '1'))).toBeVisible();
      await expect(byName(page, testText('client.projectActions.edit', {}, lang))).toBeVisible();
    }
    await byName(page, '编辑项目').click();
    const input = page.getByRole('dialog').getByRole('textbox');
    await expect(input).toBeFocused();
    await input.fill(shortName);
    for (const lang of languages) {
      await change(lang);
      const dialog = page.getByRole('dialog', { name: testText('client.projectActions.edit', {}, lang) });
      await expect(dialog).toBeVisible();
      await expect(input).toHaveValue(shortName);
      await expect(byName(page, testText('client.projectActions.replaceFolder', {}, lang)))
        .toBeInViewport({ ratio: 1 });
      await expect(byName(page, testText('client.projectBrowser.save', {}, lang))).toBeInViewport({ ratio: 1 });
      const actions = dialog.locator('.ant-modal-footer button');
      const tops = await actions.evaluateAll(nodes => nodes.map(node => Math.round(node.getBoundingClientRect().top)));
      expect(tops).toHaveLength(3);
      expect(tops[1]).toBe(tops[2]);
      expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      if (lang !== 'zh') await capture(page, mode + '-locale-' + lang);
    }
  });

  test(mode + ' rejects a folder that already belongs to another project', async ({ page }) => {
    const { button, project } = await setup(page, mode, false, false);
    await button.hover();
    await byName(page, '编辑项目').click();
    const input = page.getByRole('textbox', { name: '项目名称' });
    await expect(input).toBeFocused();
    await input.fill(shortName);
    await byName(page, '替换文件夹').click();
    const browser = page.getByRole('dialog', { name: '选择源文件夹' });
    await browser.locator('.pe-address > svg').click();
    const address = browser.getByRole('textbox', { name: '文件夹地址' });
    await address.fill(conflictPath);
    await address.press('Enter');
    await expect(browser.locator('.pe-footer input')).toHaveValue(conflictPath);
    await byName(page, '选择文件夹').click();
    await saveButton(page).click();
    await expect(page.getByRole('alert')).toHaveText('这个文件夹已用于其他项目，请选择另一个文件夹。');
    await expect(input).toHaveValue(shortName);
    await expect(saveButton(page)).toBeEnabled();
    await capture(page, mode + '-conflict');
    await page.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(project.getByText('测试', { exact: true })).toBeVisible();
    await expect(page.locator('section[aria-label="业务系统"]')).toBeVisible();
    await button.hover();
    await expect(cardFor(page, label).getByText(path)).toBeVisible();
  });

  test(mode + ' keeps totals while folded and shares pin, edit and remove across gestures', async ({ page }) => {
    test.setTimeout(100000);
    if (mode === 'local') await page.addInitScript(() => {
      const key = 'codex-switch:gui';
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ pins: ['example-0'] }));
    });
    const { button, project } = await setup(page, mode, false, false);
    const group = page.locator('section[aria-label="业务系统"]');
    const many = group.locator('button[aria-expanded]').first();
    if (mode === 'local') {
      await expect(page.getByText('需求评审 1', { exact: true })).toBeVisible();
      await expect(group.getByText('需求评审 1', { exact: true })).toHaveCount(0);
    }
    await many.click();
    await expect(many).toHaveAttribute('aria-expanded', 'false');
    await page.mouse.move(600, 80);
    await many.hover();
    await expect(cardFor(page, '业务系统').getByText('9 次聊天')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(cardFor(page, '业务系统')).toBeHidden();
    await button.hover();
    await cardFor(page, label).getByRole('button', { name: '置顶' }).click();
    await expect(project.getByLabel('已置顶')).toBeVisible();
    await button.hover();
    await expect(byName(page, '取消置顶')).toBeVisible();
    await capture(page, mode + '-pinned');
    await button.click({ button: 'right' });
    await expect(cardFor(page, label)).toBeHidden();
    const edit = page.getByRole('menuitem', { name: '编辑项目', exact: true });
    await expect(edit).toBeVisible();
    const items = await page.getByRole('menuitem').allTextContents();
    await capture(page, mode + '-menu');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toBeHidden();
    await longPress(page, button, '');
    await expect(page.getByRole('menuitem')).toHaveText(items);
    await capture(page, mode + '-longpress');
    await edit.tap();
    const input = page.getByRole('textbox', { name: '项目名称' });
    await input.fill('不保存的更改');
    await byName(page, '替换文件夹').click();
    await expect(page.locator('.pe-primary')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.pe-primary')).toBeHidden();
    await expect(byName(page, '替换文件夹')).toBeFocused();
    await expect(input).toHaveValue('不保存的更改');
    await page.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(input).toBeHidden();
    await button.hover();
    await byName(page, '编辑项目').click();
    await expect(input).toHaveValue(label);
    await byName(page, mode === 'local' ? '移除本地项目' : '移除项目').click();
    const confirmation = page.getByRole('dialog', { name: '移除这个项目？' });
    await expect(confirmation).toBeVisible();
    await expect(confirmation).toHaveCSS('opacity', '1');
    await expect(confirmation.locator(':focus')).toHaveCount(1);
    await capture(page, mode + '-remove-confirmation');
    await confirmation.getByRole('button', { name: /^取\s*消$/ }).click();
    await expect(input).toBeVisible();
    await expect(project).toBeVisible();
    await verifyRenameAndRemoval(page, mode);
  });
}
