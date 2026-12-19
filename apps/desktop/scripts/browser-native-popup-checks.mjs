import { expect as baseExpect } from '@playwright/test';
import { verifyOpeningRegion } from './browser-native-popup-animation.mjs';
const expect = baseExpect.configure({ timeout: 15_000 });

export async function assertLive({ main, child }) {
  await expect(main.locator('.native-browser-overlay-preview')).toHaveCount(0);
  expect(await child.evaluate(() => document.visibilityState)).toBe('visible');
  const frames = await child.evaluate(() => window.frameCount);
  await expect.poll(() => child.evaluate(() => window.frameCount)).toBeGreaterThan(frames + 10);
}

export async function verifyAssistantPanel({ main, popup, child, capture }, browser) {
  const assistant = main.locator('.browser-extensions-toolbar > button').first();
  const surface = main.locator('.browser-panel-surface');
  await assistant.click();
  await expect(surface).toBeVisible();
  const findPanel = () => browser.contexts().flatMap(context => context.pages())
    .find(page => page.url().endsWith('/panel'));
  await expect.poll(() => !!findPanel()).toBe(true);
  const panel = findPanel();
  const draft = panel.getByLabel('panel-draft');
  await draft.fill('整理书签');
  for (const [trigger, menu, state] of [
    [main.getByRole('button', { name: '浏览器设置', exact: true }), '.browser-bookmark-settings', 'settings'],
    [main.locator('.browser-extensions-trigger'), '.browser-extensions-menu', 'extensions'],
  ]) {
    await trigger.click();
    await expect(popup.locator(menu)).toBeVisible();
    await assertLive({ main, child });
    await assertLive({ main, child: panel });
    await expect(surface.locator('img')).toHaveCount(0);
    await expect(draft).toHaveValue('整理书签');
    await capture('assistant-' + state);
    await child.getByLabel('page-draft').click();
    await expect(popup.locator(menu)).toBeHidden();
  }
  await main.locator('.browser-side-panel > header > button').last().click();
  await expect(surface).toHaveCount(0);
  await expect.poll(() => panel.isClosed()).toBe(true);
}

export async function verifySettings({ main, popup, child, capture, nativePid }) {
  const settings = main.getByRole('button', { name: '浏览器设置', exact: true });
  await verifyOpeningRegion({ popup, nativePid, open: () => settings.click() });
  await expect(popup.locator('.browser-bookmark-settings-popup')).toBeVisible();
  await assertLive({ main, child }); await capture('settings');
  await popup.getByRole('button', { name: '所有书签', exact: true }).hover();
  await expect(popup.locator('.browser-settings-submenu-popup')).toBeVisible();
  await assertLive({ main, child }); await capture('settings-submenu');
  await settings.click();
  await expect(popup.locator('.browser-bookmark-settings-popup')).toHaveCount(0);
  await settings.click();
  await popup.getByRole('button', { name: '历史记录', exact: true }).click();
  const history = main.getByRole('tabpanel', { name: '历史记录', exact: true });
  await expect(history).toBeVisible();
  await expect(popup.getByRole('dialog', { name: '历史记录', exact: true })).toHaveCount(0);
  await history.getByRole('textbox').fill('实时');
  await expect(history.getByRole('textbox')).toHaveValue('实时');
  await main.getByRole('button', { name: '关闭 历史记录', exact: true }).click();
  await expect(history).toHaveCount(0);
  await assertLive({ main, child });
}

export async function verifyBookmarks({ main, popup, child, capture }) {
  const bookmark = main.locator('.browser-bookmark-item').first();
  await main.getByRole('button', { name: '所有书签', exact: true }).click();
  await expect(popup.locator('.browser-bookmark-menu').first()).toBeVisible();
  await assertLive({ main, child }); await capture('all-bookmarks');
  await child.getByLabel('page-draft').click();
  await bookmark.click({ button: 'right' });
  await expect(popup.getByRole('menuitem', { name: '编辑书签', exact: true })).toBeVisible();
  await capture('bookmark-context');
  await popup.getByRole('menuitem', { name: '编辑书签', exact: true }).click();
  const editor = popup.getByRole('dialog', { name: '编辑书签', exact: true });
  await expect(editor).toBeVisible();
  const title = editor.locator('input').first();
  await expect(editor).not.toHaveClass(/-appear|-enter/);
  await expect(title).toBeFocused();
  await popup.keyboard.press('ControlOrMeta+a');
  const ime = await popup.context().newCDPSession(popup);
  try {
    await ime.send('Input.imeSetComposition', { text: 'shuqian', selectionStart: 7, selectionEnd: 7 });
    // Reproduce WebView2 also delivering a raw letter while the Windows IME owns the composition.
    await ime.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'n', code: 'KeyN', text: 'n',
      windowsVirtualKeyCode: 78 });
    await ime.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'n', code: 'KeyN', windowsVirtualKeyCode: 78 });
    await expect(title).toHaveValue('shuqian');
    await ime.send('Input.insertText', { text: '实时测试页面（已编辑）' });
    await expect(title).toHaveValue('实时测试页面（已编辑）');
  } finally {
    await ime.detach();
  }
  await assertLive({ main, child }); await capture('bookmark-editor');
  await editor.getByRole('button', { name: '保 存', exact: true }).click();
  await expect(bookmark).toContainText('实时测试页面（已编辑）');
  const bounds = await bookmark.boundingBox();
  const touch = { pointerType: 'touch', pointerId: 21, isPrimary: true, button: 0,
    clientX: bounds.x + 10, clientY: bounds.y + 10 };
  await bookmark.dispatchEvent('pointerdown', touch);
  await expect(popup.getByRole('menuitem', { name: '编辑书签', exact: true })).toBeVisible();
  await bookmark.dispatchEvent('pointerup', touch);
  await assertLive({ main, child }); await capture('bookmark-long-press');
  await child.getByLabel('page-draft').click();
  await expect(popup.getByRole('menuitem', { name: '编辑书签', exact: true })).toBeHidden();
}

export async function verifyPasswords({ main, popup, child, capture }) {
  const username = child.getByLabel('username'), password = child.getByLabel('password');
  const entry = popup.locator('[data-browser-password-entry]').first();
  await username.click();
  await expect(entry).toBeVisible();
  expect(await username.evaluate(element => element === document.activeElement)).toBe(true);
  await child.keyboard.type('continue-typing');
  await expect(username).toHaveValue('continue-typing');
  await expect(entry).toBeVisible();
  await assertLive({ main, child }); await capture('password-suggestions');
  await entry.click();
  await expect(username).toHaveValue('popup-fixture@example.test');
  await expect(password).toHaveValue('fixture-only-secret');
  await expect(entry).toHaveCount(0);
  await password.click();
  await expect(entry).toBeVisible();
  await child.keyboard.press('Escape');
  await expect(entry).toHaveCount(0);
  await password.fill('replace-with-selected-account');
  await username.click();
  await expect(entry).toBeVisible();
  await child.keyboard.press('ArrowDown');
  await expect.poll(() => entry.evaluate(element => element === document.activeElement)).toBe(true);
  await capture('password-keyboard-selection');
  await popup.keyboard.press('Enter');
  await expect(entry).toHaveCount(0);
  await expect(password).toHaveValue('fixture-only-secret');
}

export async function verifyAddress({ main, popup, child, capture }) {
  const address = main.getByLabel('页面地址', { exact: true });
  await address.fill('127.0.0.1');
  const suggestions = popup.getByRole('listbox', { name: '历史记录', exact: true });
  await expect(suggestions).toBeVisible();
  expect(await address.evaluate(element => element === document.activeElement)).toBe(true);
  await address.press('ArrowDown');
  await expect(suggestions.locator('[aria-selected="true"]')).toHaveCount(1);
  await assertLive({ main, child }); await capture('address-suggestions');
  await address.press('Escape');
  await expect(suggestions).toHaveCount(0);
  await expect(address).toHaveValue('127.0.0.1');
  const destination = new URL('/history-choice', child.url()).href;
  const option = suggestions.getByRole('option').filter({ hasText: destination });
  await address.press('ArrowDown');
  await child.getByLabel('page-draft').click();
  await expect(suggestions).toHaveCount(0);
  await address.fill('127.0.0.1');
  await address.press('ArrowDown');
  await expect(option).toHaveAttribute('aria-selected', 'false');
  // WebView2 sends focusout before the popup receives pointerdown, retaining the owner's active element.
  await address.evaluate(input => input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })));
  await expect(option).toBeVisible();
  await option.click();
  await expect(address).toHaveValue(destination);
  await expect(child).toHaveURL(destination);
  await expect(suggestions).toHaveCount(0);
}
