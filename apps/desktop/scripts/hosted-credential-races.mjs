import assert from 'node:assert/strict';
import path from 'node:path';
import { expect } from '@playwright/test';

const storageKey = 'codex-switch:hosted-web-api-key';
const dialogSelector = '.hosted-web-api-key-modal';

async function submitKey(page, key) {
  const dialog = page.locator(dialogSelector);
  await expect(dialog).toBeVisible();
  await dialog.locator('input').fill(key);
  await dialog.locator('.ant-modal-footer .ant-btn-primary').click();
  await expect(dialog).toBeHidden();
}

async function verifyAuthenticatedRefresh(page, acceptedKey) {
  const refreshed = page.waitForResponse(response => response.url().includes('/__codex_switch__/api/invoke')
    && response.request().headers()['x-api-key'] === acceptedKey && response.ok());
  await page.getByRole('button', { name: '刷新', exact: true }).click();
  await refreshed;
  await expect(page.locator('[class*="tokenUsageError"]')).toBeHidden();
  assert.equal(await page.evaluate(key => localStorage.getItem(key), storageKey), acceptedKey);
  await expect(page.locator(dialogSelector)).toBeHidden();
}

/** Two real tabs share origin storage while the first tab's candidate rejection is held back. */
export async function verifyDelayedCredentialRejection(browser, { url, acceptedKey, output, hostname }) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN' });
  let release;
  const delayed = new Promise(resolve => { release = resolve; });
  let pendingRejections = 0;
  let completedRejections = 0;
  try {
    const first = await context.newPage();
    const second = await context.newPage();
    await first.route('**/__codex_switch__/api/invoke', async route => {
      if (route.request().headers()['x-api-key'] !== 'wrong-delayed-key') return route.continue();
      pendingRejections++;
      await delayed;
      await route.fulfill({ status: 401, json: {} });
      completedRejections++;
    });
    await Promise.all([first.goto(url), second.goto(url)]);
    await expect(second.locator(dialogSelector)).toBeVisible();
    await submitKey(first, 'wrong-delayed-key');
    await expect.poll(() => pendingRejections).toBeGreaterThan(0);
    assert.equal(await second.evaluate(key => localStorage.getItem(key), storageKey), null);
    await submitKey(second, acceptedKey);
    await expect.poll(() => second.evaluate(key => localStorage.getItem(key), storageKey)).toBe(acceptedKey);
    const rejectedResponse = first.waitForResponse(response => response.status() === 401
      && response.request().headers()['x-api-key'] === 'wrong-delayed-key');
    release();
    await rejectedResponse;
    await expect.poll(() => completedRejections).toBe(pendingRejections);
    // A subsequent authenticated refresh ensures the late responses have been handled by the application.
    for (const [label, page] of [['rejected-tab', first], ['authenticated-tab', second]]) {
      await verifyAuthenticatedRefresh(page, acceptedKey);
      await page.screenshot({ path: path.join(output, `${hostname}-${label}.png`), animations: 'disabled' });
    }
    return { hostname, delayedRejectionPreservedOtherTabKey: true, pendingCandidateNotPersisted: true };
  } finally {
    release();
    await context.close();
  }
}
