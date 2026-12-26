import { devices, expect, test, webkit, type Page } from '@playwright/test';
import {
  body, capture, create, Directory, entry, frame, marker, pasteMarkdown, rows, startNotes, switchMode, title, visit,
  type Mode,
} from './notes-support';

const shortcut = 'Control+Slash';
const alternate = 'Control+Shift+KeyM';
const dialog = (page: Page) => frame(page).getByRole('dialog', { name: '自定义快捷键' });
const split = (page: Page) => frame(page).locator('.vditor-sv');
const rich = (page: Page) => frame(page).locator('.vditor-wysiwyg [contenteditable=true]').first();

async function expectMode(page: Page, mode: 'sv' | 'wysiwyg') {
  const input = mode === 'sv' ? split(page) : rich(page);
  await expect(input).toBeVisible({ timeout: 15_000 });
  if (mode === 'sv') await expect(input).toHaveValue(marker + '\n');
  else await expect(input).toContainText(marker);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('remoteai:notes:editor-mode'))).toBe(mode);
}

async function openSettings(page: Page, touch: boolean, label?: string) {
  const menu = frame(page).locator('[data-type=edit-mode]');
  if (touch) await menu.tap();
  else await menu.click();
  const customize = frame(page).getByRole('button', { name: '自定义快捷键' });
  await expect(customize).toBeInViewport();
  if (label) await capture(page, label + '-shortcut-menu');
  if (touch) await customize.tap();
  else await customize.click();
  await expect(dialog(page)).toBeVisible();
}

async function submit(page: Page, save = true) {
  await dialog(page).getByRole('button', { name: save ? '保存' : '取消', exact: true }).click();
  await expect(dialog(page)).toHaveCount(0);
}

async function expectSavedToggle(page: Page, expected: string) {
  // The title reads the page preference, which arrives asynchronously from the editor frame.
  await expect.poll(() => page.evaluate(() => {
    const saved = localStorage.getItem('remoteai:notes:shortcuts');
    return saved && JSON.parse(saved).toggle;
  })).toBe(expected);
}

async function setBinding(page: Page, touch: boolean, label: string) {
  await openSettings(page, touch, label);
  const panel = dialog(page);
  const toggle = panel.locator('[data-action=toggle]');
  await expect(toggle.locator('kbd')).toHaveText('Ctrl+/');
  await capture(page, label + '-shortcut-defaults');
  await toggle.press('Control+b');
  await expect(panel.getByRole('alert')).toContainText('已占用');
  await expect(panel.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  if (!touch) await capture(page, label + '-shortcut-conflict');
  if (touch) {
    await panel.getByLabel('组合键').selectOption('Ctrl+Shift');
    await panel.getByLabel('按键', { exact: true }).selectOption('M');
  } else await toggle.press(alternate);
  await expect(toggle.locator('kbd')).toHaveText('Ctrl+Shift+M');
  await capture(page, label + '-shortcut-custom');
  expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await submit(page);
  await expectSavedToggle(page, 'Ctrl+Shift+M');
}

async function exercise(page: Page, mode: Mode, label: string) {
  const cloud = new Directory();
  const touch = mode === 'phone';
  const dark = mode === 'remote' || label === 'phone';
  await startNotes(page, { mode, cloud, dark, size: dark ? 18 : 14 });
  await visit(page, mode);
  await create(page);
  const puts = cloud.puts.length;
  await page.keyboard.press(shortcut);
  await expectMode(page, 'sv');
  await expect(frame(page).locator('.vditor-preview p')).toHaveText(marker);
  await capture(page, label + '-shortcut-split');
  await page.keyboard.press(shortcut);
  await expectMode(page, 'wysiwyg');
  await capture(page, label + '-shortcut-rich');
  await setBinding(page, touch, label);
  await rich(page).press(shortcut);
  await expect(rich(page)).toBeVisible();
  await title(page).press(alternate);
  await expectMode(page, 'sv');
  await visit(page, mode);
  await expectMode(page, 'sv');
  await split(page).press(alternate);
  await expectMode(page, 'wysiwyg');
  await openSettings(page, touch);
  await expect(dialog(page).locator('[data-action=toggle] kbd')).toHaveText('Ctrl+Shift+M');
  await dialog(page).getByRole('button', { name: '恢复默认' }).click();
  await submit(page);
  await expectSavedToggle(page, 'Ctrl+/');
  await rich(page).press(shortcut);
  await expectMode(page, 'sv');
  expect(cloud.puts).toHaveLength(puts);
}

async function customizeMovement(page: Page, touch: boolean, label: string) {
  await openSettings(page, touch);
  const panel = dialog(page);
  const up = panel.locator('[data-action=moveUp]');
  const down = panel.locator('[data-action=moveDown]');
  await expect(up).toContainText('上移');
  await expect(down).toContainText('下移');
  await expect(up.locator('kbd')).toHaveText('Alt+Shift+↑');
  await expect(down.locator('kbd')).toHaveText('Alt+Shift+↓');
  if (touch) await up.tap();
  else await up.click();
  const key = panel.getByLabel('按键', { exact: true });
  const group = panel.getByLabel('组合键');
  await expect(key).toHaveValue('ArrowUp');
  await expect(group).toHaveValue('Alt+Shift');
  await capture(page, label + '-default');
  await page.keyboard.press('Shift+Alt+ArrowDown');
  await expect(panel.getByRole('alert')).toContainText('已占用');
  await expect(panel.getByRole('alert')).toBeInViewport({ ratio: .95 });
  await expect(panel.getByRole('button', { name: '保存', exact: true })).toBeDisabled();
  await capture(page, label + '-conflict');
  if (touch) {
    await key.selectOption('ArrowUp');
    await group.selectOption('Alt');
    await down.tap();
    await group.selectOption('Alt');
  } else {
    await page.keyboard.press('Alt+ArrowUp');
    await down.click();
    await page.keyboard.press('Alt+ArrowDown');
  }
  await expect(up.locator('kbd')).toHaveText('Alt+↑');
  await expect(down.locator('kbd')).toHaveText('Alt+↓');
  await capture(page, label + '-custom');
  await submit(page);
}

async function exerciseMovement(page: Page, mode: Mode, dark: boolean, label: string) {
  const phone = mode === 'phone';
  await page.setViewportSize(phone ? { width: 393, height: 834 } : { width: dark ? 994 : 1320, height: 850 });
  await startNotes(page, { mode, cloud: new Directory(), dark, size: dark ? 18 : 14 });
  await visit(page, mode);
  await create(page);
  await pasteMarkdown(page, '## 出行准备\n\n明早九点从南门出发。\n');
  const heading = rich(page).locator('h2');
  await expect(body(page).locator('h2')).toBeVisible();
  await switchMode(page, 'wysiwyg', phone);
  await customizeMovement(page, phone, label);
  await rich(page).locator('p').first().click();
  await page.keyboard.press('Shift+Alt+ArrowUp');
  await expect(rich(page).locator('h2 + p')).toBeVisible();
  await page.keyboard.press('Alt+ArrowUp');
  await expect(rich(page).locator('p + h2')).toBeVisible();
  await expect(frame(page).locator('.vditor-panel input[placeholder^="ID"]')).toBeHidden();
  await capture(page, label + '-moved', true);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本');
  await visit(page, mode);
  await expect(rich(page).locator('p + h2')).toBeVisible({ timeout: 15_000 });
  await rich(page).locator('p').first().click();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(rich(page).locator('h2 + p')).toBeVisible();
  await openSettings(page, phone);
  const up = dialog(page).locator('[data-action=moveUp]');
  await expect(up.locator('kbd')).toHaveText('Alt+↑');
  await dialog(page).getByRole('button', { name: '恢复默认' }).click();
  await expect(up.locator('kbd')).toHaveText('Alt+Shift+↑');
  await submit(page);
  await heading.click();
  await page.keyboard.press('Shift+Alt+ArrowDown');
  await expect(rich(page).locator('p + h2')).toBeVisible();
}

test.use({ hasTouch: true });
for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' customizes both movement shortcuts, persists them and restores defaults', async ({ page }) => {
    await exerciseMovement(page, mode, mode === 'remote', 'move-keys-' + mode);
  });

  test(mode + ' switches views and saves a custom binding without editing the note', async ({ page }) => {
    const desktop = { width: mode === 'local' ? 1440 : 994, height: 732 };
    await page.setViewportSize(mode === 'phone' ? { width: 393, height: 810 } : desktop);
    await exercise(page, mode, mode);
  });
}

async function withIPhone(exerciseShortcuts: (page: Page) => Promise<void>) {
  const browser = await webkit.launch();
  try {
    const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN', deviceScaleFactor: 1 });
    await exerciseShortcuts(page);
  } finally { await browser.close(); }
}

if (process.env.NOTES_WEBKIT) {
  test('iPhone WebKit customizes movement with the touch selectors', async () => {
    await withIPhone(page => exerciseMovement(page, 'phone', true, 'move-keys-webkit'));
  });
  test('iPhone WebKit switches modes and saves a touch-selected shortcut', async () => {
    await withIPhone(page => exercise(page, 'phone', 'phone-webkit'));
  });
}

test('explicitly binding the original letter shortcuts moves only the focused rich-text block', async ({ page }) => {
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  await pasteMarkdown(page, '## 出行准备\n\n明早九点从南门出发。\n');
  await expect(body(page).locator('h2')).toBeVisible();
  await switchMode(page, 'wysiwyg');
  await openSettings(page, false);
  await dialog(page).locator('[data-action=moveUp]').press('Enter');
  await page.keyboard.press('Control+Shift+KeyU');
  await dialog(page).locator('[data-action=moveDown]').click();
  await page.keyboard.press('Control+Shift+KeyD');
  await submit(page);
  await rich(page).locator('h2').click();
  await frame(page).locator('.vditor-panel input[placeholder^="ID"]').press('Control+Shift+KeyD');
  await expect(rich(page).locator('h2 + p')).toBeVisible();
  await rich(page).locator('h2').click();
  await page.keyboard.press('Control+Shift+KeyD');
  await expect(rich(page).locator('p + h2')).toBeVisible();
  await page.keyboard.press('Control+Shift+KeyU');
  await expect(rich(page).locator('h2 + p')).toBeVisible();
});

test('cancelling, IME composition, repeats and unrelated controls leave the current mode intact', async ({ page }) => {
  await startNotes(page, { mode: 'web', cloud: new Directory() });
  await visit(page, 'web');
  await create(page);
  await openSettings(page, false);
  await page.keyboard.press(alternate);
  await page.keyboard.press('Escape');
  await expect(dialog(page)).toBeHidden();
  await openSettings(page, false);
  await expect(dialog(page).locator('[data-action=toggle] kbd')).toHaveText('Ctrl+/');
  await page.keyboard.press('a');
  await expect(dialog(page).getByRole('alert')).toContainText('Ctrl');
  await submit(page, false);
  await page.getByRole('searchbox').press(shortcut);
  await body(page).evaluate(el => {
    for (const extra of [{ repeat: true }, { isComposing: true }]) {
      el.dispatchEvent(new KeyboardEvent('keydown', { key: '/', ctrlKey: true, bubbles: true, ...extra }));
    }
  });
  await expect(body(page)).toBeVisible();
  await rows(page).first().press(shortcut);
  await expect(split(page)).toHaveValue(marker + '\n');
  await page.locator('.desktop-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await expect(page.locator('.notes-page')).toBeHidden();
  await page.keyboard.press(shortcut);
  await entry(page).click();
  await expect(split(page)).toBeVisible();
});

test('remapping an inline format disables the original shortcut', async ({ page }) => {
  await startNotes(page, { mode: 'local', cloud: new Directory() });
  await visit(page, 'local');
  await create(page);
  await openSettings(page, false);
  const bold = dialog(page).locator('[data-action=bold]');
  await bold.click();
  await bold.press('Control+Shift+KeyB');
  await submit(page);
  await expect(frame(page).locator('[data-type=bold]')).toHaveAttribute('aria-label', /Ctrl\+Shift\+B/);
  await body(page).press('Control+a');
  await page.keyboard.press('Control+b');
  await expect(body(page).locator('strong')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+KeyB');
  await expect(body(page).locator('strong')).toHaveText(marker);
});
