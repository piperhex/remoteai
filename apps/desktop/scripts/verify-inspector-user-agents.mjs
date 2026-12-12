import { expect } from '@playwright/test';

// Verify the headers received by the site independently of the page's navigator object.
export function userAgentFixture(request, response) {
  const headers = request.headers;
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({
    ua: headers['user-agent'], platform: headers['sec-ch-ua-platform'] ?? null,
    mobile: headers['sec-ch-ua-mobile'] ?? null, model: headers['sec-ch-ua-model'] ?? null,
  }));
}

const safariPhone = /\(iPhone; CPU iPhone OS .* Mobile\/\S+ Safari\//;
const presets = [
  ['iPhone 16', safariPhone], ['iPhone SE', safariPhone], ['iPhone 16 Pro Max', safariPhone],
  ['iPad Mini', /\(iPad; CPU OS .* Mobile\/\S+ Safari\//], ['iPad Pro 13', /\(Macintosh;.*Version\/[\d.]+ Safari\//],
  ['Pixel 9', /Android 14; Pixel 9\)/, 'Pixel 9'], ['Pixel 10', /Android 16; Pixel 10\)/, 'Pixel 10'],
  ['Pixel 9 Pro', /Android 14; Pixel 9 Pro\)/, 'Pixel 9 Pro'],
  ['Samsung Galaxy A55', /Android 14; SM-A556B\)/, 'SM-A556B'],
  ['Pixel 9 Pro Fold', /Android 14; Pixel 9 Pro Fold\)/, 'Pixel 9 Pro Fold'],
  ['Galaxy Z Fold 6', /Android 14; SM-F956U\)/, 'SM-F956U'],
  ['Surface Pro 10', /Windows NT .* Chrome\/[\d.]+ Safari\//, 'Surface Pro 10', 'Windows'],
  ['Nest Hub Max', /Linux aarch64.* CrKey\//, 'Nest Hub Max', 'Linux'],
  ['responsive', /Android 10; K\)/, ''],
];

function identity(child) {
  return child.evaluate(async () => ({
    headers: await (await fetch('/user-agent', { cache: 'no-store' })).json(), navigator: navigator.userAgent,
  }));
}

/** Run in a fresh, signed-in local inspector fixture. Ends the fixture account's session. */
export async function verifyProfileAccess(page) {
  const choose = selected => page.evaluate(selected => window.__TAURI_INTERNALS__.invoke('codex_gui_browser', {
    request: { threadId: 'browser-settings', command: { action: 'userAgents', selected } },
  }), selected);
  const origin = 'http://127.0.0.1:18316';
  const run = crypto.randomUUID();
  const reports = async () => (await (await fetch(origin + '/profile-results')).json()).filter(r => r.key === run);
  const systemRequests = async () => (await reports()).filter(r => r.ua?.includes(' Edg/')).length;
  const managedRequests = async () => (await reports()).filter(r => r.ua === 'Isolated/1');
  const proxyProfile = (await choose()).userAgents.profiles.find(p => p.name === 'Proxy QA');
  expect(proxyProfile).toBeDefined();
  await choose('system');
  await page.goto('http://127.0.0.1:1562/e2e/browser-bookmarks-harness.html?mode=local');
  const address = page.locator('.pm-browser-toolbar input');
  await address.fill(origin + '/profile-test?run=' + run);
  await address.press('Enter');
  await expect.poll(systemRequests).toBe(1);
  await choose(proxyProfile.id);
  await expect.poll(async () => (await reports()).find(r => r.proxy)?.proxy).toBe('Isolated/1');
  expect((await managedRequests())[0].previous).toBe('');
  await choose('system');
  await expect.poll(systemRequests).toBe(2);
  await choose(proxyProfile.id);
  await expect.poll(async () => (await managedRequests()).at(-1)?.previous).toBe('Isolated/1');
  await fetch(origin + '/profile-hold', { method: 'POST' });
  const refreshing = choose();
  try {
    await expect.poll(async () => (await fetch(origin + '/profile-waiting')).json()).toBe(true);
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('cloud_logout'));
  } finally {
    await fetch(origin + '/profile-release', { method: 'POST' });
  }
  expect((await refreshing).userAgents).toMatchObject({ selected: 'system', profiles: [] });
  await expect.poll(systemRequests).toBe(3);
  expect((await choose()).userAgents).toMatchObject({ selected: 'system', profiles: [] });
  await expect(choose(proxyProfile.id)).rejects.toBeDefined();
  await choose('chrome');
  await choose('system');
  console.log('Verified profile proxy, storage isolation and restoration on logout.');
}

export async function verifyUserAgents(page, child) {
  const toggle = page.locator('.browser-inspector-toolbar > button').first();
  const select = page.locator('.browser-device-toolbar select');
  const choose = selected => page.evaluate(selected => window.__TAURI_INTERNALS__.invoke('codex_gui_browser', {
    request: { threadId: 'browser-settings', command: { action: 'userAgents', selected } },
  }), selected);
  const { userAgents } = await choose(undefined);
  expect(userAgents.selected).toBe('chrome');
  const chrome = await identity(child);
  expect(chrome.headers.ua).toMatch(/Windows NT .* Chrome\/[\d.]+ Safari\/537\.36$/);
  expect(chrome.navigator).toBe(chrome.headers.ua);
  await choose('system');
  const native = await identity(child);
  expect(native.headers.ua).toContain(' Edg/');
  await choose('chrome');
  expect(await identity(child)).toEqual(chrome);
  await toggle.click();
  await expect.poll(async () => (await identity(child)).headers.ua).toMatch(/Android .* Chrome\/.* Mobile Safari\//);
  await choose(userAgents.profiles.find(profile => profile.name === 'QA').id);
  await expect.poll(async () => (await identity(child)).headers.ua).toBe('QA-Mobile/1.0');
  const environment = () => child.evaluate(() => [navigator.platform, navigator.hardwareConcurrency,
    Intl.DateTimeFormat().resolvedOptions().timeZone]);
  await expect.poll(environment).toEqual(['Linux armv8l', 3, 'Asia/Tokyo']);
  await toggle.click();
  await expect.poll(async () => (await identity(child)).headers.ua).toBe('QA-Desktop/1.0');
  await expect.poll(environment).toEqual(['Win32', 7, 'Asia/Tokyo']);
  await choose('system');
  const desktop = await identity(child);
  expect(desktop).toEqual(native);
  await toggle.click();
  for (const [name, pattern, model, platform = 'Android'] of presets) {
    await select.selectOption(name);
    await expect.poll(async () => (await identity(child)).headers.ua, { message: name }).toMatch(pattern);
    const { headers, navigator } = await identity(child);
    expect(headers.ua).toEqual(navigator);
    const hints = model === undefined ? { platform: null, mobile: null, model: null } : {
      platform: JSON.stringify(platform), mobile: platform === 'Android' ? '?1' : '?0', model: JSON.stringify(model),
    };
    expect(headers).toMatchObject(hints);
  }
  await select.selectOption('Pixel 9 Pro');
  await expect.poll(async () => (await identity(child)).headers.ua).toContain('Pixel 9 Pro');
  const pixel = await identity(child);
  await page.locator('.browser-device-size button').click();
  expect(await identity(child)).toEqual(pixel);
  const response = await child.goto('http://127.0.0.1:18316/user-agent');
  expect((await response.json()).ua).toBe(pixel.headers.ua);
  await child.goto('http://127.0.0.1:18316/');
  await toggle.click();
  await expect.poll(() => identity(child)).toEqual(desktop);
  await toggle.click();
  await expect.poll(() => identity(child)).toEqual(pixel);
  await page.locator('.browser-inspector-toolbar button').last().click();
  await expect.poll(() => identity(child)).toEqual(desktop);
  await choose('chrome'); expect(await identity(child)).toEqual(chrome);
  await choose('system'); expect(await identity(child)).toEqual(native);
  console.log('Verified HTTP headers for all presets, Responsive, navigation, rotation, toggle and close.');
}
