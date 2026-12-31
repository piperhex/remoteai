import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { body, capture, create, Directory, frame, name, startNotes, visit } from './notes-support';
import { outline, stats, writing } from './notes-reading-support';

async function checkReadingPanels(page: Page, mode: string) {
  await expect(outline(page)).toBeVisible();
  await body(page).press('Control+f');
  const search = frame(page).getByRole('searchbox', { name: '查找' });
  await expect(search).toBeFocused();
  await search.fill('旅行');
  await expect(frame(page).locator('#note-find output')).toHaveText('1 / 1');
  await capture(page, 'find-' + mode + '-production', true);
  await search.press('Escape');
  await page.keyboard.press('End');
  await writing(page).click();
  const panel = frame(page).getByRole('dialog', { name: '写作模式' });
  await expect(panel.getByRole('switch')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await stats(page).click();
  await expect(frame(page).getByRole('dialog', { name: '字数统计' })).toContainText('预计阅读时间');
  await capture(page, 'reading-' + mode + '-production', true);
  await page.keyboard.press('Escape');
  await expect(body(page)).toBeFocused();
}

function desktopPolicy() {
  const config = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  return Object.entries(config.app.security.csp).map(([key, value]) => key + ' ' + value).join('; ');
}

async function highlightCell(page: Page, mode: string) {
  const editor = frame(page);
  const cell = editor.locator('.vditor-wysiwyg td').first();
  await cell.click();
  await page.keyboard.insertText('已确认');
  await page.keyboard.press('Shift+ArrowLeft');
  await page.keyboard.press('Shift+ArrowLeft');
  await editor.locator('.vditor-toolbar [data-type=highlight]').click();
  await expect(cell.locator('mark')).toHaveText('确认');
  await editor.getByRole('toolbar').getByRole('button', { name: '居中' }).click();
  await expect(cell).toHaveAttribute('align', 'center');
  await capture(page, 'toolbar-' + mode + '-production');
}

async function dragDivider(page: Page, mode: string) {
  const editor = frame(page);
  const bar = editor.getByRole('separator', { name: '调整编辑区域大小' });
  const source = editor.locator('.vditor-sv');
  const before = (await source.boundingBox())!.width;
  const { x, y, width, height } = (await bar.boundingBox())!;
  await page.mouse.move(x + width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(x + width / 2 - 120, y + height / 2, { steps: 6 });
  await expect(bar).toHaveAttribute('data-dragging');
  expect((await source.boundingBox())!.width).toBeCloseTo(before - 120, 0);
  await capture(page, 'split-' + mode + '-production-dragging');
  await page.mouse.up();
  await expect(bar).not.toHaveAttribute('data-dragging');
}

// Run after build:desktop and build:web to exercise the emitted, hashed editor assets.
if (process.env.NOTES_PRODUCTION) for (const mode of ['local', 'remote', 'web'] as const) {
  test(mode + ' loads the bundled Vditor and local math fonts under the packaged policy', async ({ page }) => {
    const desktop = mode !== 'web';
    const root = resolve(desktop ? 'dist' : '../web/dist');
    const base = desktop ? 'http://127.0.0.1:1492/' : 'http://127.0.0.1:1493/web/';
    const assets: string[] = [], errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', event => {
      if (event.type() === 'error' && /content security policy|unsafe-eval/i.test(event.text())) {
        errors.push(event.text().slice(0, 200));
      }
    });
    await startNotes(page, { mode, cloud: new Directory() });
    await page.route(base + '**', async route => {
      const file = route.request().url().slice(base.length).split('?')[0] || 'index.html';
      const path = resolve(root, file);
      if (!path.startsWith(root + sep) || !existsSync(path)) return route.abort();
      if (file.startsWith('assets/notes/')) assets.push(file);
      const headers = desktop && file === 'index.html' ? { 'Content-Security-Policy': desktopPolicy() } : undefined;
      await route.fulfill({ path, headers });
    });
    await visit(page, mode);
    expect(assets).toHaveLength(0);
    await create(page);
    expect(assets).toHaveLength(1);
    expect(assets[0]).toMatch(/^assets\/notes\/editor-[0-9a-f]{16}\.js$/);
    await body(page).evaluate(el => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', '\n\n$$\nE=mc^2\n$$\n');
      el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
    });
    await expect(body(page).locator('.katex').first()).toBeAttached();
    expect(await body(page).evaluate(async () => (await document.fonts.load('16px KaTeX_Main')).length))
      .toBeGreaterThan(0);
    await capture(page, mode + '-light-production');
    await checkReadingPanels(page, mode);
    const editor = frame(page);
    await page.keyboard.press('Control+Slash');
    await expect(editor.locator('.vditor-sv')).toBeVisible();
    await expect(editor.locator('.vditor-preview .katex').first()).toBeVisible();
    await dragDivider(page, mode);
    await page.keyboard.press('Control+Slash');
    await expect(editor.locator('.vditor-wysiwyg')).toBeVisible();
    await page.keyboard.press('Control+t');
    const picker = editor.getByRole('dialog', { name: '插入表格' });
    await picker.getByRole('button', { name: '3 × 4' }).click();
    const table = editor.locator('.vditor-wysiwyg table');
    await expect(table.locator('th')).toHaveCount(4);
    await highlightCell(page, mode);
    await table.locator('td').first().click({ button: 'right' });
    await expect(editor.getByRole('menuitem', { name: '复制表格' })).toBeVisible();
    await capture(page, 'table-' + mode + '-production-menu');
    await page.keyboard.press('Escape');
    await editor.locator('[data-type=edit-mode]').click();
    await editor.getByRole('button', { name: '自定义快捷键' }).click();
    await expect(editor.getByRole('dialog').locator('[data-action=toggle] kbd')).toHaveText('Ctrl+/');
    await expect(editor.getByRole('dialog').locator('[data-action=table] kbd')).toHaveText('Ctrl+T');
    await editor.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent('download', { timeout: 15_000 }),
      page.getByRole('button', { name: '导出 Markdown' }).click(),
    ]);
    expect(download.suggestedFilename()).toBe(name + '.md');
    const markdown = readFileSync(await download.path(), 'utf8');
    for (const token of ['E=mc^2', '已==确认==', ':--------:']) expect(markdown).toContain(token);
    await page.locator('.notes-notice').getByRole('button', { name: '查看' }).click();
    const saved = page.locator('.download-workspace').getByRole('article', { name: name + '.md' });
    await expect(saved).toContainText('已完成');
    await capture(page, 'managed-note-' + mode + '-production');
    expect(errors).toEqual([]);
  });
}
