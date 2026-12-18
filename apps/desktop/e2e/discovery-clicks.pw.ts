import { expect, test } from '@playwright/test';
import { cloudStorage, enterDiscovery, preferences, pressAndHold, startDesktop } from './mind-map-support';

test.use({ hasTouch: true, viewport: { width: 1440, height: 960 } });

for (const mode of ['local', 'remote'] as const) {
  test(`Discover counts only explicit card activations in ${mode} mode`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const clicks: unknown[] = [];
    const storage = cloudStorage();
    storage.accountHost = (command, args) => {
      if (command === 'report_discovery_click') {
        clicks.push(args);
        throw new Error('Offline');
      }
      if (command === 'antigravity_account_request') return [];
    };
    await preferences(page, 14, mode === 'remote');
    await startDesktop(page, storage, () => ({}));
    await enterDiscovery(page, mode);
    const sidebar = page.locator('.app-sidebar');
    const group = page.getByRole('group', { name: '2FA', exact: true });
    const pin = group.locator('button[aria-pressed]');
    const card = group.getByRole('button', { name: '2FA', exact: true });
    const menuItem = page.getByRole('menuitem');
    const manager = page.locator('.totp-manager-actions button');
    const goBack = () => sidebar.getByRole('button', { name: '发现', exact: true }).click();
    await expect(card).toBeVisible();
    await card.click({ button: 'right' });
    await menuItem.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await sidebar.getByRole('button', { name: '2FA', exact: true }).click();
    await expect(manager).toBeVisible();
    await goBack();
    await card.scrollIntoViewIfNeeded();
    await pressAndHold(page, card, menuItem);
    await menuItem.click();
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await page.mouse.move(0, 0);
    await page.screenshot({ path: info.outputPath(`desktop-${mode}-list.png`), animations: 'disabled' });
    expect(clicks).toEqual([]);
    for (const action of ['click', 'keyboard']) {
      if (action === 'click') await card.click();
      else await card.press('Enter');
      await expect(manager).toBeVisible();
      if (action === 'click') {
        await page.screenshot({ path: info.outputPath(`desktop-${mode}-totp.png`), animations: 'disabled' });
      }
      await goBack();
      await expect(card).toBeVisible();
    }
    await expect.poll(() => clicks).toEqual([{ card: 'totp' }, { card: 'totp' }]);
  });
}
