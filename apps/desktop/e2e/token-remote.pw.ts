import { expect, test } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

for (const width of [1440, 390]) test(`remote summary pauses, resumes, and switches ranges at ${width}px`,
  async ({ page }) => {
    const directory = '../../.codex-tmp/token-lifecycle';
    mkdirSync(directory, { recursive: true });
    await page.setViewportSize({ width, height: 900 });
    let requests = 0;
    await page.route('**/token-remote-fixture?*', async route => { requests++; await route.fulfill({ body: '{}' }); });
    const stats = () => page.evaluate(() => window.tokenHost.stats());
    await page.goto('/e2e/token-remote-harness.html?updates', { waitUntil: 'domcontentloaded' });
    await expect.poll(stats).toEqual({ active: [], started: 0, stopped: 0 });
    expect(requests).toBe(0);
    await page.getByRole('button', { name: 'Open summary' }).click();
    await expect(page.locator('.chat-token-card').first()).toBeVisible();
    await expect.poll(stats).toEqual({ active: [2], started: 1, stopped: 0 });
    await page.evaluate(() => window.tokenHost.push('Pushed account'));
    await expect(page.getByText(/Pushed account/)).toBeVisible();
    await page.waitForTimeout(2100);
    expect(requests).toBe(0);
    await page.getByRole('spinbutton').fill('3');
    await page.getByRole('button', { name: /^(应用|Apply)$/ }).click();
    await expect(page.getByRole('heading', { name: /周.*Token.*总消耗|weeks.*Total tokens/ })).toContainText('3');
    await expect.poll(stats).toEqual({ active: [3], started: 2, stopped: 1 });
    await page.screenshot({ path: `${directory}/after-web-remote-open-${width}.png`, animations: 'disabled' });
    await page.getByRole('button', { name: /^(关闭|关闭详情抽屉|Close|Close details)$/ }).last().click();
    await expect(page.locator('.chat-token-summary')).not.toBeAttached();
    await expect.poll(stats).toEqual({ active: [], started: 2, stopped: 2 });
    await page.evaluate(() => window.tokenHost.push('Hidden account'));
    await page.waitForTimeout(5100);
    expect(requests).toBe(0);
    await page.getByRole('button', { name: 'Open summary' }).click();
    await expect(page.locator('.chat-token-card').first()).toBeVisible();
    await expect.poll(stats).toEqual({ active: [3], started: 3, stopped: 2 });
    await page.evaluate(() => window.tokenHost.push('Reconnected account'));
    await expect(page.getByText(/Reconnected account/)).toBeVisible();
    expect(requests).toBe(0);
    await expect(page.getByRole('spinbutton')).toHaveValue('3');
    await page.waitForTimeout(500);
    await page.screenshot({ path: `${directory}/after-web-remote-reopened-${width}.png`, animations: 'disabled' });
    writeFileSync(`${directory}/remote-${width}.json`, JSON.stringify({ width, hiddenObservationMs: 5100,
      hiddenAdditionalRequests: 0, rangeRetained: 3, requests, subscriptions: await stats(),
      sourceHashes: Object.fromEntries(['../web/src/chat/ChatTokenSummary.tsx',
        '../../shared/token-usage/useWindowVisible.ts', '../../shared/token-usage/useDocumentVisible.ts'].map(path =>
        [path, createHash('sha256').update(readFileSync(path)).digest('hex')])) }));
  });
