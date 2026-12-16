import { expect, test, webkit, type Page } from '@playwright/test';
import { Directory } from './replica-support';
import { back, capture, canvasName, create, draw, editor, elements, ready, records, rows,
  start, sync, title, visit } from './boards-support';

async function addText(page: Page, text: string, touch = false, close = true) {
  const board = editor(page);
  const tool = board.locator('label:has([data-testid=toolbar-text])').first();
  if (touch) await tool.tap();
  else await tool.click();
  const canvas = board.locator('canvas.interactive');
  const box = (await canvas.boundingBox())!;
  const position = { x: Math.round(box.width * .34), y: Math.round(box.height * .38) };
  if (touch) await canvas.tap({ position });
  else await canvas.click({ position });
  const input = board.locator('textarea.excalidraw-wysiwyg');
  await expect(input).toBeVisible();
  await page.keyboard.insertText(text);
  if (!close) return;
  await page.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
}

test('returning directly to the list preserves the text being typed', async ({ page }) => {
  const cloud = new Directory();
  await start(page, { mode: 'web', cloud });
  await visit(page, 'web');
  await create(page);
  const phrase = '即刻返回，文字仍在';
  await addText(page, phrase, false, false);
  await back(page);
  await rows(page).first().click();
  await ready(page);
  await expect.poll(() => elements(page)).toEqual(['text']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  expect((await records(page))[0].copy?.scene).toContain(phrase);
  expect(JSON.stringify(cloud.puts)).not.toContain(phrase);
});

test('offline language switching retains the scene and uses bundled toolbar translations', async ({ page }) => {
  const cloud = new Directory();
  const storage = await start(page, { mode: 'web', cloud });
  await visit(page, 'web');
  await create(page);
  await addText(page, '海边集合');
  await expect.poll(() => elements(page)).toEqual(['text']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  storage.offline = true;
  const before = cloud.puts.length;
  const descriptions = new Set<string>();
  for (const [code, label, locale] of [
    ['en', 'Infinite canvas', 'en'], ['ru', 'Бесконечный холст', 'ru-RU'],
    ['ja', '無限キャンバス', 'ja-JP'], ['zh', '无限画布', 'zh-CN'],
  ]) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, code);
    await expect(page.locator('.boards-editor')).toHaveAttribute('title', label);
    await expect(editor(page).locator('html')).toHaveAttribute('lang', locale);
    const freehand = editor(page).getByTestId('toolbar-freedraw');
    await expect.poll(() => freehand.getAttribute('aria-label').then(value =>
      !!value && !descriptions.has(value))).toBe(true);
    descriptions.add((await freehand.getAttribute('aria-label'))!);
    await capture(page, 'web-light-' + code);
  }
  expect(descriptions.size).toBe(4);
  expect((await records(page))[0].copy?.scene).toContain('海边集合');
  expect(JSON.stringify(cloud.puts)).not.toContain('海边集合');
  expect(cloud.puts).toHaveLength(before);
});

test('offline tabs preserve competing changes in separate local boards', async ({ page, context }) => {
  const other = await context.newPage();
  const cloud = new Directory();
  const first = await start(page, { mode: 'web', cloud });
  const second = await start(other, { mode: 'web', cloud });
  await visit(page, 'web');
  await visit(other, 'web');
  await create(page);
  await draw(page);
  await expect.poll(() => elements(page)).toEqual(['rectangle']);
  await expect(page.locator('.boards-status')).toContainText('本机副本');
  await sync(other);
  await expect(rows(other)).toContainText('本机副本');
  await rows(other).first().click();
  await ready(other);
  first.offline = second.offline = true;
  await title(page).fill('Day one');
  await sync(page);
  await expect(page.locator('.boards-notice')).toContainText('暂时无法同步');
  await title(other).fill('Day two');
  await expect(title(other)).toHaveValue('副本 · Day two');
  await back(other);
  await expect(rows(other)).toHaveCount(2);
  await visit(page, 'web');
  await expect(rows(page)).toHaveCount(2);
  for (const name of ['Day one', '副本 · Day two']) expect(await elements(page, name)).toEqual(['rectangle']);
  expect(cloud.list().entries[0].title).toBe(canvasName);
});

test('a signed-out desktop board persists separately and does not leak on sign-in', async ({ page }) => {
  const cloud = new Directory();
  const storage = await start(page, { mode: 'local', cloud });
  storage.signedOut = true;
  await visit(page, 'local');
  await create(page);
  await draw(page, 'freedraw');
  await expect.poll(() => elements(page)).toEqual(['freedraw']);
  await expect(page.locator('.boards-status')).toContainText('已保存到本机');
  await capture(page, 'local-light-signed-out');
  storage.signedOut = false;
  await visit(page, 'local');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator('.boards-welcome')).toBeVisible();
  expect(cloud.puts).toHaveLength(0);
  storage.signedOut = true;
  await visit(page, 'local');
  await rows(page).first().click();
  await ready(page);
  await expect.poll(() => elements(page)).toEqual(['freedraw']);
});

if (process.env.BOARDS_WEBKIT) test('mobile WebKit retains an offline sketch', async () => {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 393, height: 810 }, isMobile: true, hasTouch: true });
    const cloud = new Directory();
    const storage = await start(page, { mode: 'phone', cloud });
    storage.offline = true;
    await visit(page, 'phone');
    await create(page);
    await addText(page, '海边集合', true);
    await expect.poll(() => elements(page)).toEqual(['text']);
    await visit(page, 'phone');
    await rows(page).first().click();
    await ready(page);
    await capture(page, 'phone-light-webkit');
    await expect.poll(() => elements(page)).toEqual(['text']);
    expect(cloud.puts).toHaveLength(0);
    storage.offline = false;
    await sync(page);
    await expect(page.locator('.boards-status')).toContainText('本机副本');
  } finally { await browser.close(); }
});
