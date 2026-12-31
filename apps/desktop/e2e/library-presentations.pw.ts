import { expect, test, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { readFile } from 'node:fs/promises';
import { node, row } from './library-gestures';
import { launchOptions, modes, sample, start, startupTimeout, type Mode, type View }
  from './library-presentations-support';
import { enterDiscovery, pressAndHold } from './mind-map-support';
import { swipeSlide, wheelSlide } from './project-presentation-support';

test.use({ launchOptions });

async function checkNarrowWindow(view: View, mode: Mode) {
  const { host, list, save, frame, capture } = view;
  const page = host.page();
  const original = page.viewportSize()!;
  // Exercise the smallest native desktop window and the Web breakpoint just above the phone layout.
  await page.setViewportSize(mode === 'web' ? { width: 861, height: 820 } : { width: 1200, height: 680 });
  const toggle = host.locator('button[aria-expanded]');
  for (const expanded of [true, false]) {
    await expect(list).toBeVisible({ visible: expanded });
    await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
    await expect(save).toBeInViewport({ ratio: .99 });
    await expect(host.locator('.presentation-navigation span')).toHaveText('2 / 2');
    await expect(frame.locator('.pptxv-para:visible').filter({ hasText: 'Review' }).first()).toBeVisible();
    const controls = view.library.locator('.presentation-bar, .presentation-tools, .notes-heading:visible');
    expect(await controls.evaluateAll(nodes => nodes.every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true);
    await capture(expanded ? 'narrow-expanded' : 'narrow-collapsed');
    await toggle.click();
  }
  await page.setViewportSize(original);
  await expect(list).toBeVisible();
}

async function navigate(view: View, mode: Mode) {
  const { host, frame, capture } = view;
  const count = host.locator('.presentation-navigation span');
  const canvas = frame.locator('.pptxv-viewport');
  const review = canvas.locator('.pptxv-para:visible').filter({ hasText: '交付清单 / Review' }).first();
  // The fixture contains a blocked external image. Keep the warning in the initial capture only.
  const dismiss = frame.getByText('全部关闭', { exact: true }).first();
  if (await dismiss.isVisible()) await dismiss.click();
  await expect(count).toHaveText('1 / 2');
  if (view.phone) await swipeSlide(frame.locator('.pptxv-stage-wrap'), 'left', .89);
  else await wheelSlide(canvas, 1);
  await expect(count).toHaveText('2 / 2');
  await expect(review).toBeVisible();
  if (mode !== 'phone') {
    const toggle = host.locator('button[aria-expanded]');
    await capture('slide-expanded');
    await toggle.click();
    await expect(view.list).toBeHidden();
    await expect(count).toHaveText('2 / 2');
    await expect(review).toBeVisible();
    await capture('slide-collapsed');
    await toggle.click();
    await expect(view.list).toBeVisible();
    await checkNarrowWindow(view, mode);
    await host.locator('.pf-fullscreen-toggle').click();
    await expect(host).toHaveAttribute('data-fullscreen', 'true');
    await expect(count).toHaveText('2 / 2');
    await capture('fullscreen');
    await wheelSlide(canvas, -1);
    await expect(count).toHaveText('1 / 2');
    await capture('fullscreen-wheel-up');
    await wheelSlide(canvas, 1);
    await expect(count).toHaveText('2 / 2');
    await host.locator('.pf-fullscreen-toggle').click();
    await expect(host).toHaveAttribute('data-fullscreen', 'false');
  } else await capture('second');
  if (view.phone) await swipeSlide(frame.locator('.pptxv-viewport'), 'right', .15);
  else await host.getByRole('button', { name: '上一页' }).click();
  await expect(count).toHaveText('1 / 2');
  if (view.phone) {
    await expect(host.locator('.presentation-bar [role=status]')).toHaveCount(0);
    await capture('swipe-right');
  }
}

async function saveCopy(page: Page, name: string) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: '另存副本', exact: true }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(name);
  const bytes = await readFile(await file.path());
  const parts = unzipSync(bytes);
  expect(parts['ppt/presentation.xml']).toBeDefined();
  const slides = Object.keys(parts).filter(key => /^ppt\/slides\/slide\d+\.xml$/.test(key));
  return { bytes, slides: slides.map(path => Buffer.from(parts[path]).toString('utf8')) };
}

async function checkSidebar(page: Page, view: View) {
  const { list, host, search, capture } = view;
  const selection = node(page, 'milestones.pptx');
  const toggle = host.locator('button[aria-expanded]');
  if (view.phone) {
    await expect(toggle).toHaveCount(0);
    await expect(list).toBeHidden();
    return;
  }
  const undo = host.getByRole('button', { name: '撤销' });
  const redo = host.getByRole('button', { name: '重做' });
  const count = host.locator('.presentation-navigation span');
  const frame = await host.locator('iframe').elementHandle();
  const slides = await count.innerText();
  const before = (await host.boundingBox())!;
  const sidebar = (await list.boundingBox())!;
  await expect(toggle).toHaveAccessibleName('收起文件列表');
  await expect(toggle).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!);
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(selection).toHaveAttribute('aria-selected', 'true');
  await search.fill('MILE');
  await expect(selection).toBeVisible();
  await capture('expanded');
  await toggle.click();
  await expect(toggle).toHaveAccessibleName('展开文件列表');
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(list).toBeHidden();
  const after = (await host.boundingBox())!;
  expect(after.x).toBeCloseTo(sidebar.x, 0);
  expect(after.width).toBeCloseTo(before.width + sidebar.width, 0);
  await expect(count).toHaveText(slides);
  await expect(undo).toBeEnabled();
  await capture('collapsed');
  await undo.click();
  await expect(redo).toBeEnabled();
  await toggle.press('Enter');
  await expect(list).toBeVisible();
  await redo.click();
  await expect(count).toHaveText(slides);
  expect(await frame.evaluate(element => element.isConnected)).toBe(true);
  await expect(search).toHaveValue('MILE');
  await expect(selection).toHaveAttribute('aria-selected', 'true');
  await search.clear();
  await capture('restored');
}

async function editDeck(page: Page, view: View, mode: Mode) {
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
  await checkSidebar(page, view);
  await back.click();
  const confirm = page.getByRole('dialog');
  await expect(confirm).toBeVisible();
  await capture('unsaved');
  await confirm.getByRole('button', { name: '取消' }).click();
  await filename.fill('编辑后的进度.pptx');
  await filename.press('Enter');
  const { bytes, slides } = await saveCopy(page, '编辑后的进度.pptx');
  expect(slides).toHaveLength(compact ? 2 : 3);
  if (compact) expect(slides.join('')).toContain('加入议程');
  await expect(host.locator('.presentation-bar [role=status]')).toBeVisible();
  await view.save.click();
  await expect(host.locator('.presentation-bar [role=status]')).toHaveCount(0);
  await capture('saved');
  return { compact, bytes };
}

async function verifySavedEdits(view: View, compact: boolean) {
  const { save, frame, host } = view;
  await expect(save).toBeEnabled({ timeout: startupTimeout });
  await expect(frame.locator('.pptxv-para:visible').filter({ hasText: 'Milestones' }).first()).toBeVisible();
  await expect(host.locator('.presentation-navigation span')).toHaveText(compact ? '1 / 2' : '1 / 3');
  if (compact) {
    await expect(frame.locator('.pptxv-para:visible').filter({ hasText: '加入议程' }).first()).toBeVisible();
  }
}

test.describe('sidebar shortcut', () => {
  test.use({ hasTouch: true });
  for (const mode of ['local', 'remote', 'web'] as const) test(mode, async ({ page }) => {
    const { host, back, capture, filename, leave, create } = await start(page, mode);
    await leave.click();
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
    await create.click();
    await expect(host.locator('.presentation-save')).toBeEnabled({ timeout: startupTimeout });
    await filename.fill('季度总结.pptx');
    await sidebar.getByRole('button', { name: '发现', exact: true }).click();
    await shortcut.click();
    await expect(filename).toHaveValue('季度总结.pptx');
    await back.click();
    await host.getByRole('dialog').getByRole('button', { name: '放弃修改' }).click();
    await expect(node(page, '未命名演示文稿.pptx')).toBeVisible();
    await expect(node(page, '季度总结.pptx')).toHaveCount(0);
    await leave.click();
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
    const { library, host, importFile, save, frame, back, filename, capture } = await start(page, mode);
    await importFile({
      name: 'empty.ppt', mimeType: 'application/vnd.ms-powerpoint', buffer: Buffer.alloc(0),
    });
    await expect(library.getByRole('alert')).toContainText('无法打开演示文稿');
    await expect(library.getByRole('treeitem')).toHaveCount(0);
    await capture('error');
    await importFile('e2e/fixtures/milestones-legacy.ppt');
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
    await expect(filename).toHaveValue('milestones-legacy.ppt');
    await save.click();
    await expect(filename).toHaveValue('milestones-legacy.pptx');
    await back.click();
    await expect(node(page, 'milestones-legacy.ppt')).toHaveCount(0);
    await row(page, 'milestones-legacy.pptx').click();
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(title).toBeVisible();
    await expect(host.locator('.presentation-navigation span')).toHaveText('1 / 2');
    await capture('legacy-saved');
    await back.click();
    await importFile({ name: 'milestones.pptx', mimeType: 'application/octet-stream', buffer: bytes });
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await expect(title).toBeVisible();
    await host.getByRole('button', { name: '下一页' }).click();
    await expect(host.locator('.presentation-navigation span')).toHaveText('2 / 2');
    await expect(frame.locator('.pptxv-para:visible').filter({ hasText: 'Review' }).first()).toBeVisible();
    await capture('converted');
  });

  for (const large of [false, true]) test(large ? 'dark enlarged' : 'light default', async ({ page }) => {
    const view = await start(page, mode, { large });
    const { host, open, importFile, save, frame, back, filename, entry, capture, create, leave } = view;
    await importFile(sample);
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
    // A full navigation starts a new library instance, reading slide data back from the browser's store.
    await enterDiscovery(page, mode);
    await entry.click();
    await row(page, '编辑后的进度.pptx').click();
    await verifySavedEdits(view, compact);
    await capture('reload');
    await back.click();
    await expect(node(page, '编辑后的进度.pptx')).toBeVisible();
    await expect(node(page, 'milestones.pptx')).toHaveCount(0);
    await importFile({ name: 'edited.pptx', mimeType: 'application/octet-stream', buffer: bytes });
    await verifySavedEdits(view, compact);
    await capture('reopened');
    await back.click();
    await create.click();
    await expect(filename).toHaveValue('未命名演示文稿.pptx');
    await expect(save).toBeEnabled({ timeout: startupTimeout });
    await capture('new');
    expect((await saveCopy(page, '未命名演示文稿.pptx')).slides).toHaveLength(1);
    await back.click();
    await leave.click();
    await expect(entry).toBeVisible();
  });
});
