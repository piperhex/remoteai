import { expect, test, type Page, type TestInfo } from '@playwright/test';

async function capture(page: Page, info: TestInfo, state: string) {
  await expect.poll(() => page.locator('.ant-modal:visible, .ant-dropdown:visible').evaluateAll(popups =>
    popups.some(popup => /(?:zoom|slide-up)-(?:appear|enter|leave)/.test(popup.className)))).toBe(false);
  await page.screenshot({ path: info.outputPath(`${state}.png`), animations: 'disabled', fullPage: true });
}

for (const mode of ['desktop-local', 'desktop-remote', 'web-desktop'] as const) {
  for (const enlarged of [false, true]) {
    test(`${mode}: ${enlarged ? 'narrow enlarged' : 'default'} login and management`, async ({ page }, info) => {
      await page.addInitScript(font => {
        localStorage.setItem('codex-switch:language', 'zh');
        localStorage.setItem('codex-switch:global-font-size', String(font));
        window.open = () => null;
      }, enlarged ? 20 : 14);
      if (enlarged) await page.setViewportSize({ width: 900, height: 850 });
      const query = enlarged ? '?font=20&dark=1' : '';
      await page.goto(mode === 'desktop-local' ? '/' : `/e2e/official-accounts-${mode === 'desktop-remote' ? 'remote' : 'web'}.html${query}`);
      if (mode === 'desktop-local') {
        await page.getByRole('button', { name: '账户管理', exact: true }).click();
        if (enlarged) await page.getByRole('button', { name: '切换到暗黑主题' }).click();
        await page.getByRole('button', { name: '添加/更新账户', exact: true }).click();
        await page.getByRole('menuitem', { name: 'Codex', exact: true }).click();
        const reference = page.locator('section.modal:visible');
        await expect(reference).toBeVisible();
        await capture(page, info, `${mode}-codex-reference`);
        await reference.locator('.modal-close').click();
        await page.getByRole('button', { name: '添加/更新账户', exact: true }).click();
      } else if (mode === 'web-desktop') await page.locator('.official-account-add').click();
      if (mode !== 'desktop-remote') {
        await expect(page.getByRole('menuitem', { name: 'Antigravity', exact: true })).toBeVisible();
        await capture(page, info, `${mode}-menu`);
        await page.getByRole('menuitem', { name: 'Antigravity', exact: true }).click();
      } else await page.getByRole('button', { name: '使用 Google 账户登录', exact: true }).click();
      const dialog = page.getByRole('dialog', { name: '添加 / 更新 Antigravity 账户', exact: true });
      await expect(dialog).toBeVisible();
      const typography = await dialog.evaluate(element => ({
        body: getComputedStyle(element.querySelector('.ant-modal-body')!).fontSize,
        title: getComputedStyle(element.querySelector('.account-login-heading')!).fontSize,
      }));
      const defaultBody = mode === 'web-desktop' ? 14 : 12;
      if (enlarged) {
        // Ant Design's host algorithms derive their own hierarchy from the larger preference.
        expect(Number.parseFloat(typography.body)).toBeGreaterThan(defaultBody);
        expect(Number.parseFloat(typography.title)).toBeGreaterThan(Number.parseFloat(typography.body));
      } else {
        expect(typography.body).toBe(`${defaultBody}px`);
        expect(typography.title).toBe(`${defaultBody + 2}px`);
      }
      await info.attach('computed-typography', { body: JSON.stringify(typography), contentType: 'application/json' });
      await capture(page, info, `${mode}-login`);
      await dialog.getByRole('button', { name: /使用 Google 账户登录/ }).click();
      await expect(dialog.getByLabel('授权返回链接', { exact: true })).toBeVisible();
      await capture(page, info, `${mode}-authorization`);
      await dialog.locator('summary').click();
      const authorizationLink = dialog.getByLabel('授权链接', { exact: true });
      await expect(authorizationLink).toBeVisible();
      await expect(authorizationLink).toHaveValue(/^https:\/\/accounts\.google\.com\//);
      await capture(page, info, `${mode}-authorization-link`);
      await dialog.locator('summary').press('Space');
      await expect(authorizationLink).toBeHidden();
      await dialog.getByLabel('授权返回链接', { exact: true }).fill('http://localhost:8085/callback?state=wrong&code=x');
      await dialog.getByRole('button', { name: '验证并保存' }).click();
      await expect(dialog.getByText(/授权信息与本次登录不一致/)).toBeVisible();
      await capture(page, info, `${mode}-state-error`);
      await dialog.getByLabel('授权返回链接', { exact: true })
        .fill('http://localhost:8085/callback?state=fixture-state&code=fixture-code');
      await dialog.getByRole('button', { name: '验证并保存' }).click();
      await expect(dialog).toBeHidden();
      await expect(page.locator('tr[data-row-key^="antigravity_"]')).toBeVisible();
      await capture(page, info, `${mode}-saved-account`);
      if (mode === 'desktop-remote') {
        await page.getByRole('button', { name: '重新授权', exact: true }).click();
        await dialog.getByRole('button', { name: /使用 Google 账户登录/ }).click();
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        const cancelled = await page.evaluate(async () => {
          const path = '/e2e/antigravity-fixture.ts';
          const { calls } = await import(path); return calls.some((call: { action: string }) => call.action === 'cancel');
        });
        expect(cancelled).toBe(true);
      }
    });
  }
}
