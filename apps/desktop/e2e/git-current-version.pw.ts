import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

type Host = 'local' | 'remote' | 'web';
const path = 'config/devServer.js';
const button = (root: Page | Locator, name: string) => root.getByRole('button', { name, exact: true });
const dialog = (page: Page) => page.locator('.git-diff-modal');
const editor = (page: Page) => dialog(page).locator('.cm-content[contenteditable=true]');
const saved = (page: Page) => dialog(page).locator('.git-diff-edit-status[data-state=saved]');
const clearCaret = 'rgba(0, 0, 0, 0)';

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ['--blink-settings=caretBrowsingEnabled=true'], ignoreDefaultArgs: ['--hide-scrollbars'],
}), actionTimeout: 10_000 });

async function open(page: Page, host: Host, flags = 'gitReference') {
  await page.route(/^https:\/\/fonts\.(googleapis|gstatic)\.com\//, route => route.abort());
  await page.goto('/e2e/workspace-drawer-harness.html?workflows&mode=' + host + '&' + flags);
  if (host === 'web') {
    await button(page, '打开工具').click();
    await button(page, 'Git').click();
  } else await button(page, '打开 Git').click();
  await button(page, '查看 ' + (flags.includes('gitReference') ? path : 'src/app.ts')).click();
  await expect(dialog(page).locator('.git-diff-content')).toBeVisible();
  await expect(dialog(page)).toHaveCSS('transform', 'none');
}

async function shot(page: Page, info: TestInfo, name: string) {
  const diff = dialog(page);
  await expect(diff).toHaveCSS('opacity', '1');
  const body = diff.locator('.ant-modal-body');
  expect(await body.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: info.outputPath(name + '.png'), caret: 'initial', animations: 'disabled' });
}

async function start(page: Page, side = 'right') {
  const diff = dialog(page);
  const pane = diff.locator('[data-side="' + side + '"][data-editable=true]');
  const mark = pane.locator('[data-line="6"] code mark');
  await expect(mark).toHaveText('8080');
  await mark.click();
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).not.toHaveCSS('caret-color', clearCaret);
  expect(await editor(page).evaluate(node => {
    const selection = node.ownerDocument.getSelection();
    return selection?.anchorNode?.parentElement?.closest('.cm-line')?.textContent;
  })).toContain('port: 8080');
}

async function port(page: Page, port: string) {
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText('port: ' + port + ',');
  await expect(editor(page)).toContainText('port: ' + port);
}

async function savedRequest(page: Page) {
  return page.locator('body').evaluate(el => JSON.parse(el.dataset.gitSaved ?? 'null'));
}

for (const host of ['local', 'remote', 'web'] as const) {
  for (const dark of [false, true]) {
    const id = host + (dark ? '-dark' : '-light');
    test(id + ' edits only the current version and keeps the caret across saves', async ({ page }, info) => {
      await page.setViewportSize(dark ? { width: 1440, height: 900 } : { width: 960, height: 800 });
      await open(page, host, 'gitReference' + (dark ? '&dark&font=14' : '&font=20'));
      const diff = dialog(page);
      const previous = diff.locator('[data-side=left]');
      await expect(previous).toHaveAttribute('data-editable', 'false');
      await previous.locator('[data-line="6"] code mark').click();
      await expect(editor(page)).toHaveCount(0);
      await expect(button(diff, '下一处改动')).toHaveCSS('caret-color', clearCaret);
      await expect(button(diff, '当前版本')).toBeVisible();
      await diff.getByRole('checkbox', { name: '选择第 1 处改动' }).check();
      await page.evaluate(() => {
        const key = 'codex-switch.web.language.v1';
        localStorage.setItem(key, 'en');
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: 'en' }));
      });
      await expect(button(diff, 'Current Version')).toBeVisible();
      await shot(page, info, id + '-review');
      await start(page);
      await expect(diff.locator('.cm-merge-a .cm-content')).toHaveAttribute('contenteditable', 'false');
      await expect(diff.locator('.cm-merge-a .cm-content')).toHaveCSS('caret-color', clearCaret);
      await port(page, '8081');
      await expect(saved(page)).toBeVisible();
      await expect(editor(page)).toBeFocused();
      const first = await savedRequest(page);
      expect(first.text).toContain('\n  port: 8081,\n');
      expect(first.text).toContain("import { createServer } from 'node:http';");
      expect(first.text).toMatch(/return server;\n}\n$/);
      await page.keyboard.press('ArrowLeft');
      await shot(page, info, id + '-autosaved');
      await page.keyboard.insertText('2');
      await expect(saved(page)).toBeVisible();
      expect((await savedRequest(page)).text).toContain('port: 80812,');
      await button(diff, 'Back to diff').click();
      await expect(diff.locator('[data-side=right]')).toContainText('80812');
      await expect(diff.locator('.git-diff-actions')).toContainText('Selected lines: 0');
      await diff.locator('.ant-modal-close').click();
      await button(page, 'View ' + path).click();
      await expect(diff.locator('[data-side=right]')).toContainText('80812');
    });
  }
}

test('inserts at the clicked column and waits for the IME to commit before autosaving', async ({ page }) => {
  await page.clock.install();
  await open(page, 'local');
  await start(page);
  const session = await page.context().newCDPSession(page);
  try {
    // The click is in the middle of the highlighted 8080, inside a syntax token.
    await session.send('Input.imeSetComposition', { text: 'shi', selectionStart: 3, selectionEnd: 3 });
    await expect(editor(page)).toContainText('80shi80');
    await page.clock.fastForward(1000);
    expect(await savedRequest(page)).toBeNull();
    await session.send('Input.insertText', { text: '试' });
    await expect(saved(page)).toBeVisible();
    expect((await savedRequest(page)).text).toContain('80试80');
    await expect(editor(page)).toBeFocused();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => (await savedRequest(page)).text).toContain('port: 8080,');
  } finally { await session.detach(); }
});

test('saves new input during a slow write before file navigation and immediate close', async ({ page }) => {
  await open(page, 'remote', 'gitReference&slowSave');
  await start(page);
  await port(page, '8888');
  await expect(dialog(page).locator('[data-state=saving]')).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('  enabled: true,');
  await page.keyboard.press('Alt+ArrowRight');
  await expect(dialog(page).locator('.git-diff-name')).toHaveAttribute('title', 'config/env.config.js');
  expect((await savedRequest(page)).text).toContain('enabled: true');
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(dialog(page).locator('[data-side=right]')).toContainText('enabled: true');
  await button(dialog(page), '当前版本').click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.insertText('// edit before closing\n');
  await dialog(page).locator('.ant-modal-close').click();
  await expect(dialog(page)).toBeHidden();
  expect((await savedRequest(page)).text).toContain('edit before closing');
});

test('failed saves keep the text on screen until explicitly discarded', async ({ page }, info) => {
  await open(page, 'local', 'gitReference&failSave');
  await start(page);
  await port(page, '8765');
  await expect(dialog(page).getByRole('alert')).toBeVisible();
  await dialog(page).locator('.ant-modal-close').click();
  await expect(editor(page)).toContainText('8765');
  await shot(page, info, 'local-save-failed');
  await button(dialog(page), '返回差异').click();
  await button(page.locator('.ant-popconfirm:visible'), '确认回退').click();
  await expect(dialog(page).locator('[data-side=right]')).toContainText('8080');
  expect(await savedRequest(page)).toBeNull();
});

test('a read-only file never exposes an editing cursor', async ({ page }) => {
  await open(page, 'local', 'gitReference&readOnlySource');
  await expect(button(dialog(page), '折叠未修改的行')).toBeVisible();
  const code = dialog(page).locator('[data-side=right] [data-line="6"] code');
  await code.click();
  await expect(code).toHaveCSS('caret-color', clearCaret);
  await expect(editor(page)).toHaveCount(0);
  await expect(button(dialog(page), '当前版本')).toHaveCount(0);
  await page.keyboard.press('F4');
  const preview = dialog(page).getByRole('textbox', { name: path });
  await expect(preview).toHaveAttribute('readonly', '');
  await expect(preview).toHaveCSS('caret-color', clearCaret);
  await expect(button(dialog(page), '保存修改')).toHaveCount(0);
});

test('a clipped patch can only edit the complete source returned separately', async ({ page }) => {
  await open(page, 'local', 'gitReference&clippedPatch');
  const diff = dialog(page);
  const right = diff.locator('[data-side=right][data-editable=true]');
  await expect(right).not.toContainText('return server;');
  await right.locator('[data-line="6"] code mark').click();
  const full = diff.getByRole('textbox', { name: path });
  await expect(full).toBeFocused();
  await expect(full).not.toHaveCSS('caret-color', clearCaret);
  await page.keyboard.press('End');
  await page.keyboard.insertText(' // local');
  await expect(saved(page)).toBeVisible();
  expect((await savedRequest(page)).text).toMatch(/port: 8080, \/\/ local[\s\S]*return server;\n}\n$/);
});

test('a patch without editable source stays read-only', async ({ page }) => {
  await open(page, 'remote', 'gitReference&noSource');
  const diff = dialog(page);
  await diff.locator('[data-side=right] [data-line="6"] code').click();
  await page.keyboard.press('F4');
  await expect(diff.locator('[contenteditable=true], textarea, [data-editable=true]')).toHaveCount(0);
  expect(await savedRequest(page)).toBeNull();
});

test('preserves CRLF when editing and undoing after an autosave on an older host', async ({ page }) => {
  await open(page, 'remote', 'gitReference&legacySave&windowsSource');
  const right = dialog(page).locator('[data-side=right]');
  await right.focus();
  await page.keyboard.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('safe: true,');
  await expect(saved(page)).toBeVisible();
  const first = await savedRequest(page);
  expect(first.text).toMatch(/8080,\r\n *safe: true,\r\n/);
  expect(first.text).not.toMatch(/(^|[^\r])\n/);
  await page.keyboard.press('ControlOrMeta+z');
  await expect(saved(page)).toBeVisible();
  const second = await savedRequest(page);
  expect(second.text).not.toContain('safe: true');
  expect(second.text).not.toMatch(/(^|[^\r])\n/);
  expect(second.revision).not.toBe(first.revision);
});

test('editing a folded file saves unchanged gaps and the final newline', async ({ page }, info) => {
  await open(page, 'web');
  await page.keyboard.press('Alt+ArrowRight');
  const diff = dialog(page);
  const row = diff.locator('[data-side=right][data-editable=true] [data-line="491"] code');
  await expect(row).toContainText('option491');
  await row.click();
  await expect(editor(page)).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' // changed');
  await expect(saved(page)).toBeVisible();
  const text = (await savedRequest(page)).text as string;
  expect(text.split('\n')).toHaveLength(501);
  expect(text).toContain('export const option278 = true;\n');
  expect(text).toContain('export const option491 = true; // changed\n');
  expect(text).toMatch(/option500 = true;\n$/);
  await expect(editor(page).locator('.cm-line').filter({ hasText: 'option491' })).toBeInViewport();
  await shot(page, info, 'web-long-file');
});

test('selecting text for copy leaves the comparison intact and the blank area edits at EOF', async ({ page }) => {
  await open(page, 'local');
  const right = dialog(page).locator('[data-side=right][data-editable=true]');
  const code = right.locator('[data-line="6"] code mark');
  await code.hover();
  await expect.poll(() => dialog(page).evaluate(el => el.getAnimations().length)).toBe(0);
  const bounds = await code.boundingBox();
  if (!bounds) throw new Error('Missing line');
  await page.mouse.move(bounds.x, bounds.y + 5);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width, bounds.y + 5, { steps: 5 });
  await page.mouse.up();
  await expect(editor(page)).toHaveCount(0);
  expect(await page.evaluate(() => window.getSelection()?.toString())).toContain('8080');
  await right.click({ position: { x: 140, y: await right.evaluate(node => node.clientHeight - 14) } });
  await expect(editor(page)).toBeFocused();
  await page.keyboard.insertText('// end');
  await expect(saved(page)).toBeVisible();
  expect((await savedRequest(page)).text).toMatch(/return server;\n}\n\/\/ end$/);
});

test('the staged side cannot be edited with a click or F4', async ({ page }) => {
  await open(page, 'local', 'font=14');
  const diff = dialog(page);
  await diff.locator('.ant-modal-close').click();
  await button(page, '查看 README.md').click();
  const right = diff.locator('[data-side=right]');
  await expect(right).toHaveAttribute('data-editable', 'false');
  await right.locator('code').last().click();
  await page.keyboard.press('F4');
  await expect(diff.locator('[contenteditable=true], textarea')).toHaveCount(0);
  await expect(right).toBeVisible();
  expect(await savedRequest(page)).toBeNull();
});

test.describe('mobile web', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 848 } });
  for (const dark of [false, true]) {
    test('unified ' + (dark ? 'dark' : 'light') + ' edits only current rows', async ({ page }, info) => {
      await open(page, 'web', 'gitReference' + (dark ? '&dark&font=18' : '&font=14'));
      const removed = dialog(page).locator('[data-kind=remove] code').first();
      await removed.tap();
      await expect(editor(page)).toHaveCount(0);
      await start(page, 'unified');
      await port(page, '8181');
      await expect(saved(page)).toBeVisible();
      await expect(dialog(page).locator('.cm-deletedChunk').first()).toContainText('3000');
      await shot(page, info, 'web-phone-' + (dark ? 'dark' : 'light'));
      await button(dialog(page), '返回差异').tap();
      await expect(dialog(page).locator('[data-side=unified]')).toContainText('8181');
    });
  }
});
