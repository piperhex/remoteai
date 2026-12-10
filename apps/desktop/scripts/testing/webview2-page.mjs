import { chromium, expect } from '@playwright/test';

// WebView2 can adopt a popup without a target-created event on an existing CDP connection.
export async function connectWebView2Page(endpoint, url) {
  await expect.poll(async () => (await fetch(endpoint + '/json/list').then(response => response.json()))
    .some(target => target.url === url)).toBe(true);
  const connection = await chromium.connectOverCDP(endpoint);
  try {
    const target = () => connection.contexts().flatMap(context => context.pages()).find(page => page.url() === url);
    await expect.poll(() => Boolean(target())).toBe(true);
    return { connection, page: target() };
  } catch (error) {
    await connection.close();
    throw error;
  }
}
