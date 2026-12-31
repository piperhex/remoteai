import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

async function capture(page: Page, info: TestInfo, state: string) {
  await expect.poll(() => page.locator('.ant-modal:visible, .ant-dropdown:visible').evaluateAll(popups =>
    popups.some(popup => /(?:zoom|slide-up)-(?:appear|enter|leave)/.test(popup.className)))).toBe(false);
  await page.screenshot({
    path: info.outputPath(`${state}.png`), animations: 'disabled', caret: 'initial', fullPage: true,
  });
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
      if (mode === 'web-desktop') await page.emulateMedia({ colorScheme: enlarged ? 'dark' : 'light' });
      if (mode === 'web-desktop') {
        await page.goto('/e2e/official-accounts-web.html' + (enlarged ? '?font=20&dark=1' : ''));
      } else {
        await page.goto(mode === 'desktop-remote' ? '/?remoteAccounts' : '/');
        await page.getByRole('button', { name: '账户管理', exact: true }).click();
        if (enlarged) await page.getByRole('button', { name: '切换到暗黑主题' }).click();
      }
      if (mode === 'desktop-local') {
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
      } else {
        await page.getByRole('button', { name: /Antigravity.*Studio PC/ }).click();
        const remote = page.getByRole('dialog', { name: /远程电脑.*Studio PC/ });
        await remote.getByRole('button', { name: '使用 Google 账户登录', exact: true }).click();
      }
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
      if (mode === 'desktop-remote') {
        await expect(page.locator('.accounts-page tr[data-row-key^="antigravity_"]')).toHaveCount(0);
        const viewport = page.getByRole('dialog', { name: /远程电脑.*Studio PC/ }).locator('.ant-modal-body > div').first();
        await expect.poll(() => viewport.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
        await row.locator('.ant-table-row-expand-icon').click();
      }
      if (mode !== 'desktop-remote') {
        await expect(row.getByText(/80%/)).toBeVisible();
        await expect(row.getByText(/^0%/)).toBeVisible();
      }
      if (enlarged && mode === 'desktop-local') await row.scrollIntoViewIfNeeded();
      await capture(page, info, `${mode}-saved-account`);
      const enable = row.getByRole('button', { name: mode === 'desktop-local' ? /^启\s*用$/ : /^切\s*换$/ });
      await enable.click();
      const cancel = row.getByRole('button', { name: /^取\s*消$/ });
      await expect(cancel).toBeEnabled();
      if (mode === 'desktop-local') {
        await expect(row).toHaveClass(/active-row/);
        await expect(page.locator('.account-summary-select')).toContainText('Antigravity');
        await expect(page.locator('tr.active-row')).toHaveCount(1);
        await expect(page.getByText(/Antigravity 账户已保存/)).toBeHidden();
      }
      await capture(page, info, `${mode}-external-active`);
      if (mode === 'desktop-remote') await expect(row.getByRole('button', { name: '删除账户' })).toBeDisabled();
      else {
        await row.getByRole('button', { name: /更多/ }).click();
        await expect(page.getByRole('menuitem', { name: '删除账户' })).toHaveAttribute('aria-disabled', 'true');
        await page.keyboard.press('Escape');
      }
      await cancel.click();
      await expect(enable).toBeEnabled();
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
  await expect(menu.getByRole('menuitem')).toHaveCount(4);
  const labels = await menu.getByRole('menuitem').allTextContents();
  await page.keyboard.press('Escape');
  await row.dispatchEvent('pointerdown', {
    pointerType: 'touch', isPrimary: true, button: 0, clientX: 450, clientY: 430,
  });
  await expect(menu.getByRole('menuitem')).toHaveText(labels);
  await row.dispatchEvent('pointerup', { pointerType: 'touch', isPrimary: true });
  await menu.getByRole('menuitem', { name: '启用' }).click();
  await expect(row).toHaveClass(/active-row/);
});

for (const enlarged of [false, true]) {
  test(`desktop-remote: scroll saved accounts ${enlarged ? 'dark enlarged' : 'default'}`, async ({ page }, info) => {
    await page.addInitScript(font => {
      localStorage.setItem('codex-switch:language', 'zh');
      localStorage.setItem('codex-switch:global-font-size', String(font));
    }, enlarged ? 20 : 14);
    if (enlarged) await page.setViewportSize({ width: 900, height: 850 });
    await page.goto('/?remoteAccounts&manyAccounts');
    await page.getByRole('button', { name: '账户管理', exact: true }).click();
    if (enlarged) await page.getByRole('button', { name: '切换到暗黑主题' }).click();
    await page.getByRole('button', { name: /Antigravity.*Studio PC/ }).click();
    const modal = page.getByRole('dialog', { name: /远程电脑.*Studio PC/ });
    const rows = modal.locator('tr[data-row-key^="antigravity_"]');
    await expect(rows).toHaveCount(23);
    const viewport = modal.locator('.ant-modal-body > div').first();
    await expect.poll(() => viewport.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await expect(viewport).toHaveCSS('overflow-y', 'auto');
    await viewport.hover();
    await page.mouse.wheel(0, 4200);
    await expect(rows.last()).toBeInViewport();
    const gap = await viewport.evaluate(node => node.closest('.ant-modal-content')!.getBoundingClientRect().right
      - node.getBoundingClientRect().right);
    expect(Math.abs(gap)).toBeLessThan(2);
    await rows.last().getByRole('button', { name: /^切\s*换$/ }).click();
    const cancel = rows.last().getByRole('button', { name: /^取\s*消$/ });
    await expect(cancel).toBeEnabled();
    await expect(cancel).toBeFocused();
    await capture(page, info, 'desktop-remote-last-account');
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
    await expect(page.locator('.account-summary-select')).not.toContainText('Antigravity');
  });
}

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
  await card.getByRole('button', { name: /^启\s*用$/ }).click();
  await expect(card).toHaveClass(/\bactive\b/);
  await capture(page, info, 'desktop-local-card-active');
  const summary = page.locator('.account-summary-select');
  await summary.hover();
  await summary.locator('.ant-select-clear').click();
  await expect(card).not.toHaveClass(/\bactive\b/);
  await summary.click();
  await page.locator('.ant-select-item-option').filter({ hasText: 'Antigravity' }).click();
  await expect(card).toHaveClass(/\bactive\b/);
  await expect(summary).not.toContainText('antigravity@example.test');
});

test('external activation requires the proxy and older hosts retain management controls', async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem('codex-switch:language', 'zh'));
  await page.goto('/?saved&proxyOff');
  await page.getByRole('button', { name: '账户管理', exact: true }).click();
  const row = page.locator('tr[data-row-key^="antigravity_"]');
  const disabled = row.getByRole('button', { name: /^启\s*用$/ });
  await expect(disabled).toBeDisabled();
  await disabled.locator('..').hover();
  await expect(page.getByRole('tooltip')).toContainText('请先在这台电脑上开启本地代理');
  await expect(page.getByRole('tooltip')).toBeVisible();
  await expect(page.locator('.ant-tooltip:visible')).toHaveCSS('opacity', '1');
  await capture(page, info, 'desktop-local-proxy-off');
  await page.goto('/e2e/official-accounts-web.html?saved&legacyHost');
  const card = page.locator('.accounts-grid [data-account-source="antigravity"]');
  await expect(card.getByRole('button', { name: /更多/ })).toBeEnabled();
  await expect(card.getByRole('button', { name: /^切\s*换$/ })).toHaveCount(0);
});

for (const dark of [false, true]) {
  test(`web mobile account card ${dark ? 'dark enlarged' : 'light'}`, async ({ page }, info) => {
    await mobileManagement(page, info, dark);
  });
}

async function mobileManagement(page: Page, info: TestInfo, dark: boolean) {
  await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  await page.setViewportSize({ width: 390, height: 844 });
  const options = dark ? '&dark=1&font=18' : '';
  await page.goto(`/e2e/official-accounts-web.html?saved&antigravityOnly&twoDevices${options}`);
  const card = page.locator('.accounts-grid [data-account-source="antigravity"]');
  await expect(page.locator('.accounts-totals > span')).toHaveText(['1 个账号', '2 台在线设备']);
  const belowDevice = await page.locator('.accounts-overview-actions').evaluate(actions => {
    const device = actions.parentElement!.querySelector('.accounts-device-selector')!;
    return actions.getBoundingClientRect().top >= device.getBoundingClientRect().bottom;
  });
  expect(belowDevice).toBe(dark);
  await expect(card).toContainText('主用量窗口');
  await expect(card).toContainText('次用量窗口');
  const bounds = await card.boundingBox();
  expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(391);
  await card.scrollIntoViewIfNeeded();
  await capture(page, info, 'web-mobile-account');
  await card.getByRole('button', { name: /^切\s*换$/ }).click();
  const stop = card.getByRole('button', { name: /^取\s*消$/ });
  await expect(stop).toBeEnabled();
  await capture(page, info, 'web-mobile-account-active');
  await card.getByRole('button', { name: /更多/ }).click();
  const sheet = page.locator('.account-phone-sheet:visible');
  await expect(sheet.getByRole('button', { name: '删除账户' })).toBeDisabled();
  const captureSheet = async (name: string) => {
    await expect.poll(() => sheet.evaluate(el => Math.abs(el.getBoundingClientRect().bottom - innerHeight)))
      .toBeLessThan(1);
    await page.screenshot({ path: info.outputPath(name + '.png'), animations: 'disabled', caret: 'initial' });
  };
  await expect(sheet.getByRole('button', { name: '删除账户' })).toBeInViewport({ ratio: 1 });
  await captureSheet('web-mobile-active-menu');
  await sheet.locator('.sheet-close').last().click();
  await expect(sheet).toBeHidden();
  await stop.click();
  await expect(card.getByRole('button', { name: /^切\s*换$/ })).toBeEnabled();
  await mobileAccountActions(card, sheet, captureSheet);
  await page.locator('.accounts-device-selector').click();
  const home = sheet.getByRole('option', { name: 'Home PC' });
  await expect(home).toBeInViewport();
  await expect(sheet.getByRole('option', { name: 'Work PC' })).toHaveAttribute('aria-selected', 'true');
  expect(await sheet.locator('.adaptive-sheet-content').evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await captureSheet('web-mobile-device');
  await home.click();
  await expect(sheet).toBeHidden();
  await expect(card.getByRole('button', { name: /^切\s*换$/ })).toBeDisabled();
  await expect(card).toContainText('请先在这台电脑上开启本地代理');
  await capture(page, info, 'web-mobile-proxy-off');
  await card.locator('summary').click();
  await expect(card).toContainText('gemini-3.1-pro-high');
  await page.mouse.move(175, 650);
  await page.mouse.wheel(0, 2000);
  await expect(card.getByText('125', { exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath('web-mobile-bottom.png'), animations: 'disabled', caret: 'initial' });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.goto(`/e2e/official-accounts-web.html?saved&antigravityOnly&manyDevices${options}`);
  await page.locator('.accounts-device-selector').click();
  const list = sheet.locator('.adaptive-sheet-content');
  await expect(list).toBeVisible();
  await expect.poll(() => list.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await list.evaluate(el => Math.abs(el.getBoundingClientRect().right
    - el.closest('.account-phone-sheet')!.getBoundingClientRect().right))).toBeLessThanOrEqual(1);
  await list.hover();
  await page.mouse.wheel(0, 3000);
  await expect(sheet.getByRole('option', { name: 'Device 24' })).toBeInViewport();
  await captureSheet('web-mobile-device-bottom');
  await page.keyboard.press('End');
  await expect(sheet.getByRole('option', { name: 'Device 24' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.locator('.accounts-device-selector')).toBeFocused();
}

async function mobileAccountActions(card: Locator, sheet: Locator,
  captureSheet: (name: string) => Promise<void>) {
  const more = card.getByRole('button', { name: /更多/ });
  await more.click();
  await sheet.getByRole('button', { name: '重新授权' }).click();
  await expect(sheet).toHaveCount(1);
  await sheet.getByRole('button', { name: /使用 Google 账户登录/ }).click();
  const save = sheet.getByRole('button', { name: '验证并保存' });
  await expect(save).toBeDisabled();
  const input = sheet.getByLabel('授权返回链接', { exact: true });
  await input.fill('http://localhost:8085/callback?state=wrong&code=x');
  await expect(input).toBeFocused();
  await expect(input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await save.click();
  await expect(sheet.getByRole('alert')).toContainText('授权信息与本次登录不一致');
  await captureSheet('web-mobile-reauthorize');
  await input.fill('http://localhost:8085/callback?state=fixture-state&code=fixture-code');
  await save.click();
  await expect(sheet).toBeHidden();
  await more.click();
  await sheet.getByRole('button', { name: '删除账户' }).click();
  await expect(sheet).toHaveCount(1);
  const cancel = sheet.getByRole('button', { name: '取消', exact: true });
  await expect(cancel).toBeVisible();
  await captureSheet('web-mobile-confirm-remove');
  await cancel.click();
  await expect(sheet).toBeHidden();
  await expect(card).toBeVisible();
}
