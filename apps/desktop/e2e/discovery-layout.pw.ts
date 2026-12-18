import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1920, height: 1080 } });

test('Discover keeps the nonselectable hint beside the title when text wraps', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'en');
    localStorage.setItem('codex-switch:global-font-size', '24');
  });
  await page.goto('/');
  await page.locator('.app-sidebar').getByRole('button', { name: 'Discover', exact: true }).click();
  const gallery = page.getByRole('region', { name: 'Discover', exact: true });
  const title = gallery.getByRole('heading');
  const hint = gallery.getByRole('paragraph');
  for (const text of [title, hint]) {
    await expect(text).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(text).toHaveCSS('user-select', 'none');
    await expect(text).toHaveCSS('cursor', 'default');
  }
  const titleBox = (await title.boundingBox())!;
  const hintBox = (await hint.boundingBox())!;
  const lineHeight = await hint.evaluate(el => parseFloat(getComputedStyle(el).lineHeight));
  expect(hintBox.x).toBeGreaterThan(titleBox.x + titleBox.width);
  expect(hintBox.y).toBeLessThan(titleBox.y + titleBox.height);
  expect(hintBox.height).toBeGreaterThan(lineHeight);
});

test('the card pin stays visible and follows the theme color while pinned', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('codex-switch:language', 'en');
    localStorage.setItem('codex-switch:theme-color', '#865ac7');
  });
  await page.goto('/');
  const sidebar = page.locator('.app-sidebar');
  await sidebar.getByRole('button', { name: 'Discover', exact: true }).click();
  const group = page.getByRole('group', { name: 'Coze', exact: true });
  const card = group.getByRole('button', { name: 'Coze', exact: true });
  const toggle = group.locator('button[aria-pressed]');
  const pin = toggle.locator('svg');
  await expect(pin).toBeVisible();
  const initialStroke = await pin.evaluate(el => getComputedStyle(el).stroke);
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await expect(sidebar.getByRole('button', { name: 'Coze' })).toBeVisible();
  await expect(pin).toHaveCSS('stroke', 'rgb(134, 90, 199)');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('codex-switch:theme-color-changed', {
    detail: '#35ada7',
  })));
  await expect(pin).toHaveCSS('stroke', 'rgb(53, 173, 167)');
  await card.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Remove from sidebar' }).click();
  await expect(pin).toBeVisible();
  await expect(pin).toHaveCSS('stroke', initialStroke);
  await toggle.focus();
  await page.keyboard.press('Space');
  await page.reload();
  await sidebar.getByRole('button', { name: 'Discover', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  await toggle.click();
  await expect(sidebar.getByRole('button', { name: 'Coze' })).toHaveCount(0);
});

for (const collapsed of [false, true]) {
  test(`Discover adapts its columns with 16px gutters and the sidebar ${collapsed ? 'collapsed' : 'expanded'}`,
    async ({ page }) => {
      await page.addInitScript(value => {
        localStorage.setItem('codex-switch:language', 'en');
        localStorage.setItem('codex-switch:sidebar-collapsed', String(value));
      }, collapsed);
      await page.goto('/');
      const sidebar = page.locator('.app-sidebar');
      await sidebar.getByRole('button', { name: 'Discover', exact: true }).click();
      const gallery = page.getByRole('region', { name: 'Discover', exact: true });
      const cards = gallery.getByRole('group');
      await expect(cards.first()).toBeVisible();
      for (const [width, columns] of [[1279, 4], [1280, 5], [1599, 5], [1600, 6], [1920, 6]]) {
        await page.setViewportSize({ width, height: 1080 });
        const sidebarRight = await sidebar.evaluate(el => el.getBoundingClientRect().right);
        const header = (await gallery.locator('header').boundingBox())!;
        expect(header.x).toBe(sidebarRight);
        expect(header.x + header.width).toBe(width);
        const layout = await cards.evaluateAll(buttons => {
          const bounds = buttons.map(button => button.getBoundingClientRect());
          return {
            firstRowCount: bounds.filter(box => box.top === bounds[0].top).length,
            left: Math.min(...bounds.map(box => box.left)),
            right: Math.max(...bounds.map(box => box.right)),
          };
        });
        expect(layout.firstRowCount, `viewport ${width}px`).toBe(columns);
        expect(layout.left - sidebarRight).toBeCloseTo(16, 1);
        expect(width - layout.right).toBeCloseTo(16, 1);
      }
    });
}
