import { expect } from '@playwright/test';

async function readIdentity() {
  const hints = await navigator.userAgentData.getHighEntropyValues(['fullVersionList']);
  return { ua: navigator.userAgent, brands: hints.brands, versions: hints.fullVersionList };
}

export function serviceWorkerFixture(response) {
  response.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
  response.end(`const read = ${readIdentity}; const startup = read();
    self.onmessage = event => event.waitUntil(Promise.all([startup, read()])
      .then(([startup, current]) => event.ports[0].postMessage({ startup, current })));`);
}

async function readWorker(page, scope) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Service worker identity probe timed out')), 10000);
  });
  const probe = page.evaluate(async scope => {
    const registration = await navigator.serviceWorker.register('/worker-identity.js', { scope });
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (worker.state !== 'activated') {
      await new Promise(resolve => worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') resolve();
      }));
    }
    const { port1, port2 } = new MessageChannel();
    try {
      const reply = new Promise(resolve => { port1.onmessage = event => resolve(event.data); });
      worker.postMessage('identity', [port2]);
      return await reply;
    } finally { port1.close(); }
  }, scope);
  try { return await Promise.race([probe, deadline]); }
  finally { clearTimeout(timer); }
}

export async function verifyServiceWorkerIdentity(host, page) {
  const choose = selected => host.evaluate(selected => window.__TAURI_INTERNALS__.invoke('codex_gui_browser', {
    request: { threadId: 'browser-settings', command: { action: 'userAgents', selected } },
  }), selected);
  const base = '/worker-probe-' + crypto.randomUUID();
  const before = base + '/before/', after = base + '/after/';
  const origin = new URL(page.url()).origin;
  try {
    await choose('system');
    await page.goto(origin + before);
    const native = await page.evaluate(readIdentity);
    expect(native.brands.map(b => b.brand)).toContain('Microsoft Edge WebView2');
    expect((await readWorker(page, before)).startup).toEqual(native);
    await choose('chrome');
    const chrome = await page.evaluate(readIdentity);
    expect(chrome.ua).toMatch(/Chrome\/[\d.]+ Safari\/537\.36$/);
    expect(chrome.brands.map(b => b.brand)).toContain('Google Chrome');
    expect(chrome.versions.map(b => b.brand)).toContain('Google Chrome');
    await expect.poll(async () => (await readWorker(page, before)).current).toEqual(chrome);
    await page.goto(origin + after);
    expect(await readWorker(page, after)).toEqual({ startup: chrome, current: chrome });
    const mobileMode = host.locator('.browser-inspector-toolbar > button').first();
    if (await mobileMode.isVisible()) {
      await mobileMode.click();
      try {
        await expect.poll(async () => (await readWorker(page, after)).current.ua).toContain('Android');
        expect((await readWorker(page, after)).current).toEqual(await page.evaluate(readIdentity));
      } finally { await mobileMode.click(); }
      await expect.poll(async () => (await readWorker(page, after)).current).toEqual(chrome);
    }
    await choose('system');
    await expect.poll(async () => (await readWorker(page, after)).current).toEqual(native);
    expect(await page.evaluate(readIdentity)).toEqual(native);
    console.log(JSON.stringify({ native, chrome }));
  } finally {
    await choose('system');
    await page.evaluate(async prefix => {
      for (const registration of await navigator.serviceWorker.getRegistrations()) {
        if (new URL(registration.scope).pathname.startsWith(prefix + '/')) await registration.unregister();
      }
    }, base);
  }
}
