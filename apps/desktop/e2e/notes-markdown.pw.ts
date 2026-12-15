import { expect, test, type Page } from '@playwright/test';
import { back, body, capture, create, Directory, frame, name, rows, startNotes, title, visit } from './notes-support';

const markdown = [
  '## 周六 · 湖畔散步', '',
  '从 **南门** 出发，沿着湖边的小路往北走。', '',
  '- [x] 确认集合时间', '- [ ] 带上相机和水', '',
  '| 时间 | 地点 |', '| --- | --- |', '| 09:00 | 湖边咖啡馆 |', '| 11:30 | 码头 |', '',
  '> 记得在日落前回到栈桥。', '',
  '```js', 'const distance = 8', '```', '',
].join('\n');

async function mode(page: Page, next: 'ir' | 'wysiwyg' | 'sv') {
  const editor = frame(page);
  // Wait until Vditor has finished rebuilding selection and toolbar state after a mode change.
  await expect(editor.locator('.vditor-hint:visible')).toHaveCount(0);
  await editor.locator('[data-type=edit-mode]').click({ timeout: 5000 });
  await editor.locator('[data-mode=' + next + ']').click({ timeout: 5000 });
  await expect(editor.locator('.vditor-' + next).first()).toBeVisible();
}

async function paste(page: Page, text: string) {
  await body(page).click();
  await page.keyboard.press('Control+a');
  await body(page).evaluate((el, md) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', md);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, text);
}

for (const modeName of ['local', 'remote', 'web', 'phone'] as const) {
  test(modeName + ' formats Markdown, switches modes and searches offline content', async ({ page }) => {
    const cloud = new Directory();
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const dark = modeName === 'web' || modeName === 'remote';
    if (modeName === 'phone') await page.setViewportSize({ width: 393, height: 810 });
    await startNotes(page, { mode: modeName, cloud, dark });
    await visit(page, modeName);
    await create(page);
    await paste(page, markdown);
    await expect(body(page).locator('table')).toContainText('码头');
    await expect(body(page).locator('input[type=checkbox]')).toHaveCount(2);
    await page.keyboard.press('Control+s');
    await expect(page.locator('.notes-status')).toContainText('本机副本');
    await title(page).focus();
    const label = modeName + (dark ? '-dark-' : '-light-');
    await capture(page, label + 'markdown');
    const version = cloud.list().entries[0].revision;
    await mode(page, 'wysiwyg');
    await expect(frame(page).locator('.vditor-wysiwyg table')).toContainText('码头');
    await title(page).focus();
    await capture(page, label + 'wysiwyg');
    await mode(page, 'sv');
    await expect(frame(page).locator('.vditor-sv')).toHaveValue(/南门/);
    if (modeName !== 'phone') await expect(frame(page).locator('.vditor-preview table')).toBeVisible();
    await capture(page, label + 'source');
    await mode(page, 'ir');
    await expect(body(page)).toContainText('湖边咖啡馆');
    await page.keyboard.press('Control+s');
    await expect(page.locator('.notes-status')).toContainText('版本 ' + version);
    await back(page);
    await page.getByRole('searchbox').fill('咖啡馆');
    await expect(rows(page)).toHaveCount(1);
    await rows(page).first().click();
    await expect(body(page)).toContainText('湖边咖啡馆');
    await expect(title(page)).toHaveValue(name);
    expect(JSON.stringify(cloud.puts)).not.toContain('湖边');
    expect(errors).toEqual([]);
  });
}

test('editor content cannot load external resources and uses local math rendering', async ({ page }) => {
  const requests: string[] = [];
  await page.route('https://external.invalid/**', route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  await paste(page, '![remote](https://external.invalid/image.png)\n\n$$\nE = mc^2\n$$\n\n');
  await title(page).focus();
  await expect(body(page).locator('.katex').first()).toBeAttached({ timeout: 8000 });
  await expect(page.locator('.notes-editor')).toHaveAttribute('sandbox', 'allow-scripts');
  expect(requests).toHaveLength(0);
});
