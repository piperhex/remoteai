// @vitest-environment jsdom
import { expect, test } from 'vitest';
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
