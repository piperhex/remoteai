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
      const row = mode === 'web-desktop' ? page.locator('.accounts-grid [data-account-source="antigravity"]')
        : page.locator('tr[data-row-key^="antigravity_"]');
      await expect(row).toBeVisible();
      await expect(row.getByText(/Antigravity$/)).toBeVisible();
      if (mode === 'desktop-local') {
        const table = page.locator('.account-table-wrap');
        await expect(table.locator(row)).toHaveCount(1);
        await expect(table.locator('tr[data-row-key]').filter({ hasText: 'Codex' }).first()).toBeVisible();
        await expect(row.getByRole('checkbox')).toBeDisabled();
      }
      if (mode === 'desktop-remote') await row.locator('.ant-table-row-expand-icon').click();
      if (mode !== 'desktop-remote') {
        await expect(row.getByText(/80%/)).toBeVisible();
        await expect(row.getByText(/^0%/)).toBeVisible();
      }
      if (enlarged && mode === 'desktop-local') await row.scrollIntoViewIfNeeded();
      await capture(page, info, `${mode}-saved-account`);
      if (mode !== 'desktop-remote') {
        const menu = row.getByRole('button', { name: /更多/ });
        await menu.click();
        await page.getByRole('menuitem', { name: '刷新账户状态' }).click();
        await menu.click();
        await page.getByRole('menuitem', { name: '重新授权' }).click();
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button', { name: 'Close', exact: true }).click();
        await menu.click();
        await page.getByRole('menuitem', { name: '删除账户' }).click();
        await page.getByRole('dialog', { name: '删除账户' }).getByRole('button', { name: '删除账户' }).click();
        await expect(row).toHaveCount(0);
      } else {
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

test('source filter, window mapping and row gestures', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('codex-switch:language', 'zh'));
  await page.goto('/?saved');
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  const table = page.locator('.account-table-wrap');
  const row = table.locator('tr[data-row-key^="antigravity_"]');
  const source = table.getByRole('columnheader', { name: /账户来源/ });
  await source.locator('.ant-table-filter-trigger').click();
  const filter = page.locator('.ant-table-filter-dropdown:visible');
  await filter.getByText('Antigravity', { exact: true }).click();
  await filter.locator('.ant-btn-primary').click();
  await expect(table.locator('tr[data-row-key]')).toHaveCount(1);
  const headers = await table.locator('thead th').allTextContents();
  const primary = row.locator('td').nth(headers.findIndex(text => text.includes('主用量窗口')));
  const secondary = row.locator('td').nth(headers.findIndex(text => text.includes('次用量窗口')));
  await expect(primary).toContainText('80%'); await expect(secondary).toContainText('60%');
  await row.locator('.ant-table-row-expand-icon').click();
  await expect(table.locator('.ant-table-expanded-row')).toContainText('gemini-3.1-pro-high');
  await capture(page, info, 'desktop-local-filtered-details');
  await row.click({ button: 'right' });
  const menu = page.locator('.account-row-context-menu');
  await expect(menu.getByRole('menuitem')).toHaveCount(3);
  const labels = await menu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await row.dispatchEvent('pointerdown', {
    pointerType: 'touch', isPrimary: true, button: 0, clientX: 450, clientY: 430,
  });
  await expect(menu.getByRole('menuitem')).toHaveText(labels);
  await row.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
});

test('existing Antigravity account alone in card mode', async ({ page }, info) => {
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'zh');
    localStorage.setItem('codex-switch:account-display-mode', 'cards');
  });
  await page.goto('/?saved&antigravityOnly');
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  const card = page.locator('.account-card-grid .account-card');
  await expect(card).toHaveCount(1);
  await expect(card.getByText('Antigravity', { exact: true })).toBeVisible();
  await expect(card).toContainText('80%');
  await expect(page.locator('.accounts-page .empty-state')).toHaveCount(0);
  await capture(page, info, 'desktop-local-card');
});

test('web mobile shows both windows on the account card', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/e2e/official-accounts-web.html?saved');
  const card = page.locator('.accounts-grid [data-account-source="antigravity"]');
  await expect(card).toContainText('主用量窗口');
  await expect(card).toContainText('次用量窗口');
  const bounds = await card.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
  await card.scrollIntoViewIfNeeded();
  await capture(page, info, 'web-mobile-account');
});
