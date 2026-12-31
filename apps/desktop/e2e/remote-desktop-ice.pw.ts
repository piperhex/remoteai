import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { expect, test } from '@playwright/test';
import { WebSocketServer } from 'ws';

test('real desktop peers connect when legacy candidates arrive after the first empty signal', async ({ page }) => {
  test.slow();
  await page.goto('/e2e/remote-desktop-ice.html');
  const result = await page.evaluate(async () => {
    const path = '/e2e/remote-desktop-ice.ts';
    const fixture: typeof import('./remote-desktop-ice') = await import(path);
    return fixture.connectLegacyDesktopIce();
  });
  expect(result.reads).toBeGreaterThanOrEqual(2);
  expect(result.delivered).toBeGreaterThan(0);
  expect(result).toMatchObject({ answers: 1, failures: 0 });
});

test('real desktop peers connect through delayed ICE push without empty signal requests', async ({ page }) => {
  test.slow();
  const relay = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(relay, 'listening');
  relay.on('connection', socket => {
    // Delay beyond three former 400 ms reads. No candidate values are logged.
    socket.on('message', data => {
      const timer = setTimeout(() => { if (socket.readyState === socket.OPEN) socket.send(data.toString()); }, 1500);
      socket.once('close', () => clearTimeout(timer));
    });
  });
  try {
    await page.goto('/e2e/remote-desktop-ice.html');
    const result = await page.evaluate(async endpoint => {
      const path = '/e2e/remote-desktop-ice.ts';
      const fixture: typeof import('./remote-desktop-ice') = await import(path);
      return fixture.connectDesktopIce(endpoint);
    }, `ws://127.0.0.1:${(relay.address() as AddressInfo).port}`);
    expect(result.pushes).toBeGreaterThan(0);
    expect(result).toMatchObject({ answers: 1, empty: 0, remaining: 0, failures: 0 });
  } finally {
    relay.clients.forEach(socket => socket.terminate());
    relay.close();
  }
});
