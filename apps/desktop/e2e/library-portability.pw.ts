import { randomUUID } from 'node:crypto';
import { devices, expect, test, webkit } from '@playwright/test';
import { button, capture, dialog, node } from './library-gestures';
import { child, other, setup, top, visit } from './library-support';

function sample() {
  const parentId = randomUUID();
  const folders = [
    { id: parentId, parentId: '', title: top },
    { id: randomUUID(), parentId, title: child },
    { id: randomUUID(), parentId: '', title: other },
  ];
  return { revision: 1, folders, placements: [] };
}

for (const kind of ['boards', 'mind-map', 'workbooks'] as const) {
  test(kind + ' keeps user folder names and translates controls offline', async ({ page }) => {
    await setup(page, kind, { mode: 'web', dark: false, tree: sample() });
    await visit(page, kind, 'web');
    await expect(node(page, top)).toBeVisible();
    await button(page, '展开全部').click();
    await page.context().setOffline(true);
    const search = page.getByRole('searchbox');
    const placeholders = new Set<string>();
    const roots = new Set<string>();
    for (const lang of ['en', 'ja', 'ru', 'zh']) {
      const before = await search.getAttribute('placeholder');
      await page.evaluate(value => {
        const key = 'codex-switch.web.language.v1';
        localStorage.setItem(key, value);
        window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
      }, lang);
      await expect(search).not.toHaveAttribute('placeholder', before!);
      const placeholder = await search.getAttribute('placeholder');
      expect(placeholder).toBeTruthy();
      expect(placeholder).not.toContain('client.');
      placeholders.add(placeholder!);
      roots.add(await page.locator('.notes-root').innerText());
      await expect(node(page, child)).toHaveAttribute('aria-level', '2');
    }
    expect(roots.size).toBe(4);
    expect(placeholders.size).toBe(4);
  });

  if (process.env.LIBRARY_WEBKIT) test(kind + ' moves a subtree by tapping its handle on iPhone WebKit', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN' });
      const tree = await setup(page, kind, { mode: 'phone', dark: true, size: 18, tree: sample() });
      await visit(page, kind, 'phone');
      await node(page, other).locator('.notes-grip').tap();
      await dialog(page).getByRole('button', { name: child, exact: true }).tap();
      await dialog(page).getByRole('button', { name: '移动', exact: true }).tap();
      await expect(node(page, other)).toHaveAttribute('aria-level', '3');
      await expect.poll(() => tree().revision).toBeGreaterThan(1);
      await visit(page, kind, 'phone');
      await expect(node(page, other)).toHaveAttribute('aria-level', '3');
      await capture(page, kind + '-webkit-dark-18-tree');
    } finally { await browser.close(); }
  });
}
