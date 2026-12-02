import { expect, test, type Locator, type Page } from '@playwright/test';
import { setupLounge } from './lounge-support';

const wide = { width: 1440, height: 900 };
const webURL = process.env.LOUNGE_TEST_WEB_URL ?? 'http://127.0.0.1:1486/web/';

async function metrics(dialog: Locator, selectors: string[]) {
  return dialog.evaluate((node, selectors) => selectors.map(selector => {
    const element = node.querySelector<HTMLElement>(selector);
    if (!element) throw new Error(`Missing dialog element: ${selector}`);
    return { font: getComputedStyle(element).fontSize, height: element.offsetHeight };
  }), selectors);
}

async function resizeDialog(page: Page, dialog: Locator, narrowWidth: number, selectors: string[]) {
  await expect(dialog).toHaveCSS('transform', 'none');
  const before = await metrics(dialog, selectors);
  await page.setViewportSize({ width: narrowWidth, height: 700 });
  expect(await metrics(dialog, selectors)).toEqual(before);
  await expect(dialog.getByRole('textbox')).toBeInViewport();
  expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  return before;
}

for (const mode of ['local', 'remote', 'web']) {
  for (const size of [14, 24]) {
    test(`${mode} at ${size}px keeps profile and new chat controls at the host scale`, async ({ page }) => {
      const web = mode === 'web';
      const narrowWidth = web ? 900 : 560;
      await page.setViewportSize(wide);
      await page.addInitScript(value => localStorage.setItem('codex-switch:global-font-size', String(value)), size);
      const relay = await setupLounge(page, web);
      relay.names.nicknames.set('bob', '小舟');
      await page.goto(web ? webURL : `/e2e/lounge-harness.html?mode=${mode}`);
      await relay.ready();
      await page.getByRole('button', { name: '在线交流', exact: true }).click();
      relay.push('大家好！');
      const message = page.locator('.lounge-message').first();
      await message.locator('.lounge-bubble').click({ button: 'right' });
      await page.getByRole('menuitem', { name: '个人资料', exact: true }).click();
      const profile = page.getByRole('dialog', { name: '个人资料' });
      const [title, input, label, nickname, avatar, field] = await resizeDialog(page, profile, narrowWidth,
        ['.ant-modal-title', 'input', 'label', '.lounge-nickname-value', '.lounge-avatar', '.ant-input-affix-wrapper']);
      const body = await profile.locator('.ant-modal-body').evaluate(node => getComputedStyle(node).fontSize);
      const defaultBody = web ? 14 : 12;
      if (size === 14) expect(body).toBe(`${defaultBody}px`);
      else expect(parseFloat(body)).toBeGreaterThan(defaultBody);
      for (const control of [input, label, nickname]) expect(control.font).toBe(body);
      expect(avatar.height).toBe(await message.locator('.lounge-avatar').evaluate(node => node.clientHeight));
      await profile.getByRole('textbox').press('Escape');
      await expect(profile).toBeHidden();

      await page.setViewportSize(wide);
      for (const id of ['carol', 'mark', 'dana', 'hank', 'ruth']) relay.private('你好', { id, account: id });
      await page.getByRole('button', { name: '新聊天', exact: true }).click();
      const chat = page.getByRole('dialog', { name: '新聊天' });
      const [chatTitle, search, row, submit, searchField] = await resizeDialog(page, chat, narrowWidth,
        ['.ant-modal-title', 'input', '.lounge-new-chat-person', 'button[type=submit]', '.ant-input-affix-wrapper']);
      expect(chatTitle).toEqual(title);
      for (const control of [search, row, submit]) expect(control.font).toBe(body);
      expect(searchField.height).toBe(field.height);
      await expect(chat.getByRole('button', { name: '发起私聊', exact: true })).toBeInViewport({ ratio: 1 });
    });
  }
}
