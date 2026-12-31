import { expect, test, webkit } from '@playwright/test';
import { back, body, capture, create, Directory, marker, name, rows, startNotes, sync, title, visit } from './notes-support';

if (process.env.NOTES_WEBKIT) test('mobile WebKit restores a new offline draft and publishes only its directory entry',
  async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage({ viewport: { width: 393, height: 810 }, isMobile: true, hasTouch: true });
      const cloud = new Directory();
      const storage = await startNotes(page, { mode: 'phone', cloud });
      storage.offline = true;
      await visit(page, 'phone');
      await page.locator('.notes-add').tap();
      await title(page).fill(name);
      await body(page).tap({ timeout: 20_000 });
      await page.keyboard.insertText(marker);
      await expect(body(page)).toContainText(marker);
      await sync(page);
      await expect(page.locator('.notes-status')).toContainText('等待同步');
      await visit(page, 'phone');
      await expect(body(page)).toContainText(marker, { timeout: 20_000 });
      await expect(title(page)).toHaveValue(name);
      await capture(page, 'phone-light-webkit');
      expect(cloud.puts).toHaveLength(0);
      storage.offline = false;
      await sync(page);
      await expect(page.locator('.notes-status')).toContainText('版本 1');
      expect(cloud.puts).toHaveLength(1);
      expect(JSON.stringify(cloud.list())).not.toContain(marker);
    } finally { await browser.close(); }
  });

test('two tabs cannot evict a local replica or silently overwrite each other while offline',
  async ({ page, context }) => {
    const other = await context.newPage();
    const cloud = new Directory();
    const first = await startNotes(page, { mode: 'web', cloud });
    const second = await startNotes(other, { mode: 'web', cloud });
    await visit(page, 'web');
    await visit(other, 'web');
    await create(page);
    await sync(other);
    await expect(rows(other)).toContainText('本机副本');
    await rows(other).first().click();
    await expect(body(other)).toContainText(marker);
    first.offline = second.offline = true;
    await title(page).fill('本机修改');
    await sync(page);
    await expect(page.locator('.notes-notice')).toContainText('暂时无法同步');
    await title(other).fill('另一份修改');
    await expect(title(other)).toHaveValue('副本 · 另一份修改');
    await expect(rows(other)).toHaveCount(2);
    await expect(other.locator('.notes-status')).toContainText('等待同步');
    await visit(page, 'web');
    await expect(rows(page)).toHaveCount(2);
    for (const text of ['本机修改', '副本 · 另一份修改']) {
      await rows(page).filter({ hasText: text }).click();
      await expect(body(page)).toContainText(marker);
      await back(page);
    }
    expect(cloud.list().entries[0].title).toBe(name);
  });

test('switching languages keeps offline content and loads translated controls without a CDN', async ({ page }) => {
  const cloud = new Directory();
  const storage = await startNotes(page, { mode: 'web', cloud });
  await visit(page, 'web');
  await create(page);
  storage.offline = true;
  const locales = [
    ['en', 'Note text', 'en-US'], ['ja', 'ノート本文', 'ja-JP'], ['ru', 'Текст заметки', 'ru-RU'],
    ['zh', '笔记正文', 'zh-CN'],
  ];
  const translated = new Set<string>();
  const shortcutLabels = new Set<string>();
  for (const [language, label, locale] of locales) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, language);
    await expect(page.locator('.notes-editor')).toHaveAttribute('title', label);
    await expect(body(page)).toContainText(marker);
    await expect(page.frameLocator('.notes-editor').locator('html')).toHaveAttribute('lang', locale);
    const editor = page.frameLocator('.notes-editor');
    await editor.locator('[data-type=edit-mode]').click();
    const settings = editor.locator('.note-command').last();
    await expect(settings).toBeInViewport();
    const shortcutLabel = await settings.innerText();
    expect(shortcutLabel).not.toMatch(/client\.notes/);
    shortcutLabels.add(shortcutLabel);
    await settings.click();
    await expect(editor.getByRole('dialog', { name: shortcutLabel })).toBeVisible();
    await capture(page, 'web-' + language + '-shortcut-locale');
    await page.keyboard.press('Escape');
    await expect(editor.getByRole('dialog')).toBeHidden();
    await rows(page).first().press('Shift+F10');
    const menu = page.locator('.notes-file-menu');
    const actions = menu.getByRole('menuitem');
    await expect(actions).toHaveCount(6);
    const labels = await actions.allTextContents();
    expect(labels.filter(label => label.includes('Markdown'))).toHaveLength(2);
    for (const action of labels) {
      expect(action.trim()).not.toMatch(/^client\.|^$/);
      translated.add(action);
      if (!action.includes('Markdown')) continue;
      await expect(page.getByRole('button', { name: action, exact: true })).toBeVisible();
    }
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
  }
  expect(translated.size).toBe(locales.length * 6);
  expect(shortcutLabels.size).toBe(locales.length);
});
