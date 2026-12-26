import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';
import { cloudStorage, enterDiscovery, preferences, pressAndHold, startDesktop, startWeb } from './mind-map-support';

test.use({ launchOptions: testBrowserLaunchOptions({ args: ['--blink-settings=caretBrowsingEnabled=true'] }) });

const output = process.env.PRESENTATION_SCREENSHOTS ?? '../../.codex-tmp/presentations/discovery';
const sample = 'e2e/fixtures/milestones.pptx';
const modes = ['local', 'remote', 'web', 'phone'] as const;
const startupTimeout = 50_000;
type Mode = typeof modes[number];

async function start(page: Page, mode: Mode, large: boolean) {
  const desktop = mode === 'local' || mode === 'remote';
  if (large && mode !== 'phone') await page.setViewportSize({ width: 1060, height: 760 });
  await preferences(page, large ? 19 : 14, large);
  if (desktop) await startDesktop(page, cloudStorage(), () => ({}));
  else await startWeb(page);
  await enterDiscovery(page, mode);
  const entry = page.getByRole('button', { name: mode === 'phone' ? 'PPT' : 'PPT 演示文稿', exact: true });
  await entry.scrollIntoViewIfNeeded();
  const capture = async (state: string) => {
    await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
    const name = `${mode}-${large ? 'dark-large' : 'light-default'}-${state}.png`;
    await page.screenshot({ path: join(output, name), animations: 'disabled', caret: 'initial' });
  };
  await capture('discovery');
  await entry.click();
  const host = page.locator('.presentation-page');
  const open = host.getByRole('button', { name: '打开文件' });
  await expect(open).toBeVisible();
  await expect(open).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  const size = await open.evaluate(element => parseFloat(getComputedStyle(element).fontSize));
  if (large) expect(size).toBeGreaterThan(14);
  else expect(size).toBe(desktop ? 12 : 14);
  await expect(host).toHaveAttribute('data-mobile', String(mode === 'phone'));
  await expect(host.getByRole('heading')).toHaveText('PPT 演示文稿');
  await capture('welcome');
  return { capture, entry, host, open, save: host.locator('.presentation-save'),
    input: host.locator('input[type=file]'), frame: host.frameLocator('iframe'),
    filename: host.getByRole('textbox', { name: '文件名' }), back: host.locator('.presentation-bar button').first() };
}

async function navigate(view: Awaited<ReturnType<typeof start>>, mode: Mode) {
  const { host, frame, capture } = view;
  const count = host.locator('.presentation-navigation span');
  await expect(count).toHaveText('1 / 2');
  await host.getByRole('button', { name: '下一页' }).click();
  await expect(count).toHaveText('2 / 2');
  await expect(frame.locator('.pptxv-para:visible').filter({ hasText: 'Review' }).first()).toBeVisible();
  if (mode !== 'phone') {
    await host.locator('.pf-fullscreen-toggle').click();
    await expect(host).toHaveAttribute('data-fullscreen', 'true');
    await expect(count).toHaveText('2 / 2');
    await capture('fullscreen');
    await host.locator('.pf-fullscreen-toggle').click();
    await expect(host).toHaveAttribute('data-fullscreen', 'false');
  } else await capture('second');
  await host.getByRole('button', { name: '上一页' }).click();
  await expect(count).toHaveText('1 / 2');
}

async function saveCopy(page: Page, name: string) {
  const download = page.waitForEvent('download');
  await page.locator('.presentation-save').click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(name);
  const bytes = await readFile(await file.path());
  const parts = unzipSync(bytes);
  expect(parts['ppt/presentation.xml']).toBeDefined();
  const slides = Object.keys(parts).filter(key => /^ppt\/slides\/slide\d+\.xml$/.test(key));
  return { bytes, slides: slides.map(path => Buffer.from(parts[path]).toString('utf8')) };
}

async function editDeck(page: Page, view: Awaited<ReturnType<typeof start>>, mode: Mode) {
  const { frame, filename, capture, host, back } = view;
  const compact = await frame.getByRole('button', { name: '幻灯片', exact: true }).first().isVisible();
  if (compact) {
    const press = async (name: string) => {
      const button = frame.getByRole('button', { name, exact: true }).first();
      if (mode === 'phone') await button.tap();
      else await button.click();
    };
    await press('插入');
    await press('文本框');
    await expect(frame.locator('[contenteditable=true]:visible')).toBeVisible();
    await page.keyboard.insertText('加入议程');
    await filename.focus();
    await capture('edited');
  } else {
    await frame.getByRole('button', { name: '新建幻灯片', exact: true }).first().click();
  }
  await expect(host.locator('.presentation-bar [role=status]')).toBeVisible();
  await back.click();
  const confirm = host.getByRole('dialog');
  await expect(confirm).toBeVisible();
  await capture('unsaved');
  await confirm.getByRole('button', { name: '取消' }).click();
  await filename.fill('编辑后的进度');
  const { bytes, slides } = await saveCopy(page, '编辑后的进度.pptx');
  expect(slides).toHaveLength(compact ? 2 : 3);
  if (compact) expect(slides.join('')).toContain('加入议程');
  await expect(host.locator('.presentation-bar [role=status]')).toHaveCount(0);
  await capture('saved');
  return { compact, bytes };
}

test.describe('sidebar shortcut', () => {
  test.use({ hasTouch: true });
  for (const mode of ['local', 'remote', 'web'] as const) test(mode, async ({ page }) => {
    const { host, back, capture, filename } = await start(page, mode, false);
    await back.click();
    const name = 'PPT 演示文稿';
    const card = page.getByRole('group', { name, exact: true }).getByRole('button', { name, exact: true });
    const sidebar = page.locator(mode === 'web' ? '.desktop-sidebar' : '.app-sidebar');
    const shortcut = sidebar.getByRole('button', { name, exact: true });
    const item = page.getByRole('menuitem');
    await card.click({ button: 'right' });
    await expect(item).toHaveText('添加到侧栏');
    await item.click();
    await expect(shortcut).toBeVisible();
    await capture('pinned');
    await shortcut.click();
    await host.getByRole('button', { name: '新建演示文稿' }).click();
    await expect(host.locator('.presentation-save')).toBeEnabled({ timeout: startupTimeout });
    await filename.fill('季度总结');
    await sidebar.getByRole('button', { name: '发现', exact: true }).click();
    await shortcut.click();
    await expect(filename).toHaveValue('季度总结');
    await back.click();
    await back.click();
    await card.scrollIntoViewIfNeeded();
    await pressAndHold(page, card, item);
    await expect(item).toHaveText('从侧栏移除');
    await item.click();
    await expect(shortcut).toHaveCount(0);
  });
});

for (const mode of modes) test.describe(`presentation discovery ${mode}`, () => {
  if (mode === 'phone') test.use({ viewport: { width: 393, height: 820 }, isMobile: true, hasTouch: true });
  test('rejects an invalid file, loads a legacy PPT and reopens its PPTX copy', async ({ page }) => {
    const { host, input, save, frame, back, filename, capture } = await start(page, mode, false);
    await input.setInputFiles({
      name: 'empty.ppt', mimeType: 'application/vnd.ms-powerpoint', buffer: Buffer.alloc(0),
    });
    await expect(host.getByRole('alert')).toContainText('无法打开演示文稿');
    await capture('error');
    await input.setInputFiles('e2e/fixtures/milestones-legacy.ppt');
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(filename).toHaveValue('milestones-legacy.ppt');
    await expect(frame.getByText('preencoded.png', { exact: true })).toHaveCount(0);
    const title = frame.locator('.pptxv-para:visible').filter({ hasText: 'Milestones' }).first();
    await expect(title).toBeVisible();
    await capture('legacy');
    const { bytes, slides } = await saveCopy(page, 'milestones-legacy.pptx');
    expect(slides).toHaveLength(2);
    expect(slides.join('')).toMatch(/Milestones/);
    expect(slides[0]).not.toMatch(/<a:t>preencoded\.png/);
    await back.click();
    await input.setInputFiles({ name: 'milestones.pptx', mimeType: 'application/octet-stream', buffer: bytes });
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await expect(title).toBeVisible();
    await host.getByRole('button', { name: '下一页' }).click();
    await expect(host.locator('.presentation-navigation span')).toHaveText('2 / 2');
    await expect(frame.locator('.pptxv-para:visible').filter({ hasText: 'Review' }).first()).toBeVisible();
    await capture('converted');
  });

  for (const large of [false, true]) test(large ? 'dark enlarged' : 'light default', async ({ page }) => {
    const view = await start(page, mode, large);
    const { host, open, input, save, frame, back, filename, entry, capture } = view;
    const choose = page.waitForEvent('filechooser');
    await open.click();
    await (await choose).setFiles(sample);
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(host.locator('iframe')).toHaveAttribute('sandbox', 'allow-scripts');
    await expect(filename).toHaveValue('milestones.pptx');
    await expect(filename).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    const title = frame.locator('.pptxv-para:visible').filter({ hasText: 'Milestones' }).first();
    await expect(title).toBeVisible();
    await capture('sample');
    await navigate(view, mode);
    const { compact, bytes } = await editDeck(page, view, mode);
    await back.click();
    await expect(open).toBeVisible();
    await input.setInputFiles({ name: 'edited.pptx', mimeType: 'application/octet-stream', buffer: bytes });
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await expect(title).toBeVisible();
    await expect(host.locator('.presentation-navigation span')).toHaveText(compact ? '1 / 2' : '1 / 3');
    if (compact) await expect(frame.locator('.pptxv-para:visible')
      .filter({ hasText: '加入议程' }).first()).toBeVisible();
    await capture('reopened');
    await back.click();
    await host.getByRole('button', { name: '新建演示文稿' }).click();
    await expect(filename).toHaveValue('未命名演示文稿.pptx');
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await capture('new');
    expect((await saveCopy(page, '未命名演示文稿.pptx')).slides).toHaveLength(1);
    await back.click();
    await back.click();
    await expect(entry).toBeVisible();
  });
});
