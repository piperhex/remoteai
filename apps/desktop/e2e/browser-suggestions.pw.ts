import { expect, test } from '@playwright/test';
import { seedAddressHistory, verifyAddressSuggestions } from './browser-suggestions-checks';

for (const mode of ['local', 'remote']) for (const sidebar of [false, true]) for (const enlarged of [false, true]) {
  const label = `desktop-${mode}-${sidebar ? 'sidebar' : 'main'}-${enlarged ? 'dark-20px-narrow' : 'light-14px'}`;
  test(label, async ({ page }, info) => {
    await page.setViewportSize({ width: enlarged ? 900 : 1440, height: 900 });
    await seedAddressHistory(page, `bookmarks-${mode}`);
    const query = `mode=${mode}${sidebar ? '&sidebar=1' : ''}${enlarged ? '&dark=1&font=20' : ''}`;
    await page.goto(`/e2e/browser-bookmarks-harness.html?${query}`, { waitUntil: 'domcontentloaded' });
    await verifyAddressSuggestions({ page, info, label });
  });
}

test('keyboard previews keep the typed history matches until the address is edited', async ({ page }) => {
  await seedAddressHistory(page, 'bookmarks-local');
  await page.goto('/e2e/browser-bookmarks-harness.html?mode=local');
  const address = page.getByRole('combobox', { name: '页面地址', exact: true });
  const rows = page.getByRole('listbox').getByRole('option');
  await address.fill('cl');
  await expect(rows).toHaveCount(4);
  const originalRows = await rows.allTextContents();
  for (const [key, index] of [['ArrowDown', 0], ['ArrowDown', 1], ['ArrowUp', 0], ['ArrowUp', 3]] as const) {
    const url = await rows.nth(index).locator('.browser-address-suggestion-url').innerText();
    await address.press(key);
    await expect(address).toHaveValue(url);
    await expect(rows.nth(index)).toHaveAttribute('aria-selected', 'true');
    await expect(rows).toHaveText(originalRows);
  }
  await address.press('Escape');
  await expect(address).toHaveValue('cl');
  await address.press('ArrowDown');
  await address.press('End');
  await address.press('Backspace');
  await expect(address).toHaveValue('https://cloud.example.test/tr');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toHaveAttribute('aria-selected', 'false');
});
