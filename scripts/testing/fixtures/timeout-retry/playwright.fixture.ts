import { expect, test } from '@playwright/test';
import { attempt, hang } from './attempt.mjs';

test('timeout_once', async () => {
  if (attempt('timeout_once') === 0) {
    console.error('first timeout diagnostic');
    await hang();
  }
});

test('persistent_timeout', async () => { attempt('persistent_timeout'); await hang(); });
test('assertion_failure', () => { attempt('assertion_failure'); expect('timeout').toBe('assertion failure'); });
test('passes', () => { attempt('passes'); expect(true).toBe(true); });

test('browser_timeout', { timeout: 5_000 }, async ({ page }) => {
  await page.setContent('<p>Timeout retry evidence</p>');
  if (attempt('browser_timeout') === 0) await page.locator('missing-button').click({ timeout: 200 });
});
