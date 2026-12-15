import { expect, test } from '@playwright/test';
import { back, body, capture, create, Directory, marker, name, rows, startNotes, title, visit } from './notes-support';

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  test(mode + ' creates a private offline note and restores it after reload', async ({ page }) => {
    const cloud = new Directory();
    const dark = mode === 'remote' || mode === 'phone';
    if (mode === 'phone') await page.setViewportSize({ width: 393, height: 810 });
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const storage = await startNotes(page, { mode, dark, cloud });
    const label = mode + (dark ? '-dark' : '-light');
    await visit(page, mode, label + '-discovery');
    await capture(page, label + '-empty');
    await create(page);
    expect(JSON.stringify(cloud.puts)).not.toContain(marker);
    await capture(page, label + '-edit');
    await back(page);
    await expect(rows(page)).toHaveCount(1);
    await capture(page, label + '-list');
    storage.offline = true;
    await visit(page, mode);
    await expect(rows(page)).toHaveCount(1);
    await rows(page).first().click();
    await expect(title(page)).toHaveValue(name);
    await expect(body(page)).toContainText(marker, { timeout: 15_000 });
    await expect(page.locator('.notes-notice')).toContainText('暂时无法同步');
    await capture(page, label + '-offline');
    expect(errors).toEqual([]);
  });
}
