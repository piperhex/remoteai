import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 1920, height: 1080 } });

for (const collapsed of [false, true]) {
  test(`Discover cards keep 16px outer gutters with the sidebar ${collapsed ? 'collapsed' : 'expanded'}`,
    async ({ page }) => {
      await page.addInitScript(value => {
        localStorage.setItem('codex-switch:language', 'en');
        localStorage.setItem('codex-switch:sidebar-collapsed', String(value));
      }, collapsed);
      await page.goto('/');
      const sidebar = page.locator('.app-sidebar');
      await sidebar.getByRole('button', { name: 'Discover', exact: true }).click();
      const cards = page.getByRole('region', { name: 'Discover', exact: true }).getByRole('button');
      await expect(cards.first()).toBeVisible();
      const sidebarRight = await sidebar.evaluate(el => el.getBoundingClientRect().right);
      const gaps = await cards.evaluateAll((buttons, sidebarRight) => {
        const bounds = buttons.map(button => button.getBoundingClientRect());
        return {
          left: Math.min(...bounds.map(box => box.left)) - sidebarRight,
          right: window.innerWidth - Math.max(...bounds.map(box => box.right)),
        };
      }, sidebarRight);
      expect(gaps.left).toBeCloseTo(16, 1);
      expect(gaps.right).toBeCloseTo(16, 1);
    });
}
