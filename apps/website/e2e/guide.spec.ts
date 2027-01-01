import { expect, test } from '@playwright/test';
import { basePath } from '../scripts/site.config.mjs';

const guide = `${basePath}guide/`;

test('landscape readers can scroll the article and chapter list independently', async ({ page }) => {
  await page.setViewportSize({ width: 1477, height: 774 });
  await page.goto(guide);
  const sidebar = page.locator('.guide-navigation');
  const list = page.locator('#guide-results');
  const search = page.getByRole('searchbox');
  const last = list.locator('a').last();
  await expect(search).toBeEnabled();
  await page.mouse.move(1000, 450);
  await page.mouse.wheel(0, 1100);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(1000);
  await expect(sidebar).toBeInViewport({ ratio: 1 });
  const headerBottom = await page.locator('.site-header').evaluate(el => el.getBoundingClientRect().bottom);
  const sidebarTop = () => sidebar.evaluate(el => el.getBoundingClientRect().top);
  const pinned = await sidebarTop();
  expect(pinned).toBeGreaterThanOrEqual(headerBottom);
  await expect(last).not.toBeInViewport();
  const before = await page.evaluate(() => scrollY);
  await list.hover();
  await page.mouse.wheel(0, 1000);
  await expect(last).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => scrollY)).toBe(before);
  await expect(search).toBeInViewport({ ratio: 1 });
  await search.fill('Office PC');
  await expect(list.locator('a')).toHaveCount(1);
  await expect(list.locator('a')).toBeInViewport();
  expect(await list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await search.press('Escape');
  await expect(list.locator('a').first()).toBeInViewport();
  await expect.poll(sidebarTop).toBe(pinned);
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await expect(page.locator('.footer-bottom > :last-child')).toBeInViewport({ ratio: 1 });
  await expect.poll(sidebarTop).toBe(pinned);
  await expect(search).toBeInViewport({ ratio: 1 });
  const footerTop = await page.locator('.site-footer').evaluate(el => el.getBoundingClientRect().top);
  expect(await sidebar.evaluate(el => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(footerTop);
});

test('a deep link reveals the active chapter without moving the requested step', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 600 });
  await page.goto(guide + 'troubleshooting/#step-3');
  const current = page.locator('#guide-results a[aria-current="page"]');
  await expect(current).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#step-3 h2')).toBeInViewport();
  await page.setViewportSize({ width: 1440, height: 1100 });
  await expect(page.locator('.site-footer')).toBeInViewport();
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
  const list = page.locator('#guide-results');
  await expect.poll(() => list.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
  await page.setViewportSize({ width: 1024, height: 600 });
  await expect(current).toBeInViewport({ ratio: 1 });
  await list.hover();
  await page.mouse.wheel(0, -1000);
  await expect(list.locator('a').first()).toBeInViewport({ ratio: 1 });
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight, behavior: 'instant' }));
  await expect(page.locator('.site-footer')).toBeInViewport();
  await expect(list.locator('a').first()).toBeInViewport({ ratio: 1 });
  const sidebar = page.locator('.guide-navigation');
  const headerBottom = await page.locator('.site-header').evaluate(el => el.getBoundingClientRect().bottom);
  await expect.poll(() => sidebar.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThanOrEqual(headerBottom);
  const search = page.getByRole('searchbox');
  await search.fill('Office PC');
  await expect(list.locator('a')).toHaveCount(1);
  await search.press('Escape');
  await expect(current).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#guide-list')).toBeHidden();
  await expect(page.locator('.guide-navigation')).toHaveCSS('position', 'static');
});

test('search matches steps and captions, clears, and links to the right section', async ({ page }) => {
  await page.goto(guide);
  const input = page.getByRole('searchbox', { name: '搜索操作步骤' });
  const entries = page.locator('#guide-results a');
  await expect(entries).toHaveCount(15);
  await expect(page.locator('.guide-heading .guide-demo')).toHaveAttribute('href', basePath + 'demo/?t=0');
  await input.fill('没有这样的操作');
  await expect(page.locator('.guide-empty')).toBeVisible();
  await expect(entries).toHaveCount(0);
  await page.getByRole('button', { name: '清空搜索' }).click();
  await expect(input).toBeFocused();
  await expect(entries).toHaveCount(15);
  await input.fill(' office   pC ');
  await expect(entries).toHaveCount(1);
  await expect(entries).toHaveAttribute('href', guide + 'connect/#step-2');
  await input.press('Escape');
  await expect(input).toHaveValue('');
  await input.fill('确认运行验证');
  await expect(entries).toHaveCount(1);
  await input.press('Enter');
  await expect(page).toHaveURL(/\/guide\/checks\/#step-2$/);
  await expect(page.locator('#step-2 h2')).toBeInViewport();
  await expect(page.locator('.guide-group [aria-current]')).toContainText('验证当前项目');
  await expect(page.locator('.desktop-nav [aria-current]')).toContainText('使用指南');
  await page.locator('.language-switch summary').click();
  const english = page.locator('.language-link[hreflang=en]');
  await expect(english).toHaveAttribute('href', basePath + 'en/guide/checks/#step-2');
  await english.click();
  await expect(page).toHaveURL(/\/en\/guide\/checks\/#step-2$/);
  await expect(page.locator('#step-2 h2')).toBeInViewport();
});

test('feature pages, guide topics and video chapters point directly to the relevant operation', async ({ page }) => {
  await page.goto(basePath + 'features/providers/');
  await page.locator('.feature-heading .cta-actions a').last().click();
  await expect(page).toHaveURL(/\/guide\/providers\/$/);
  await page.getByRole('searchbox').fill('双重验证');
  await page.locator('#guide-results a').click();
  await expect(page).toHaveURL(/\/features\/two-factor\/#getting-started$/);
  await expect(page.locator('#getting-started h2')).toBeInViewport();
  await page.goto(guide + 'review/');
  await page.locator('.guide-quick-links a').click();
  await expect(page).toHaveURL(/\/demo\/\?t=17$/);
  const player = page.locator('video');
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThanOrEqual(17);
});

test('chapters link in order, zoom the original image and keep the chapter across languages', async ({ page }) => {
  await page.goto(guide);
  await page.locator('.guide-actions a').first().click();
  await expect(page).toHaveURL(/\/guide\/install\/$/);
  await page.locator('.guide-pagination [rel=next]').click();
  await expect(page).toHaveURL(/\/guide\/accounts\/$/);
  await page.locator('#step-2 .screenshot').last().click();
  const preview = page.locator('dialog[open]');
  await expect(preview).toBeVisible();
  await expect(preview.locator('img')).toHaveAttribute('src', basePath + 'media/guide-switcher.webp');
  await page.keyboard.press('Escape');
  await expect(preview).toHaveCount(0);
  await page.locator('.guide-pagination [rel=prev]').click();
  await page.locator('.language-switch summary').click();
  await page.locator('.language-link[hreflang=en]').click();
  await expect(page).toHaveURL(/\/en\/guide\/install\/$/);
  await expect(page.locator('.guide-group a[aria-current]')).toContainText('Install');
  await page.locator('.language-switch summary').click();
  await page.locator('.language-link[hreflang=ja]').click();
  await expect(page).toHaveURL(/\/ja\/guide\/install\/$/);
  await expect(page.locator('.guide-group a[aria-current]')).toContainText('アシスタント');
});

test('copy the exact sample task or leave selectable text when clipboard access fails', async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: (text: string) => {
        if (sessionStorage.getItem('copied')) return Promise.reject(new DOMException('Unavailable'));
        sessionStorage.setItem('copied', text);
        return Promise.resolve();
      },
    } });
  });
  await page.goto(guide + 'send/');
  const sample = page.locator('.guide-example p');
  const button = page.locator('.guide-example button');
  await button.click();
  await expect(button).toHaveText('已复制');
  expect(await page.evaluate(() => sessionStorage.getItem('copied'))).toBe(await sample.textContent());
  await button.click();
  await expect(button).toContainText('手动复制');
  await expect(sample).not.toHaveCSS('user-select', 'none');
});

test('phone readers can open the guide, search and view each check in order', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(guide + 'mobile/');
  const menu = page.locator('.guide-toggle');
  await expect(page.locator('#guide-list')).toBeHidden();
  await menu.click();
  await expect(page.getByRole('searchbox')).toBeVisible();
  await page.getByRole('searchbox').fill('验证当前项目');
  await page.locator('#guide-results a').first().click();
  await expect(page).toHaveURL(/\/guide\/checks\/$/);
  await expect(page.locator('#guide-list')).toBeHidden();
  const pictures = page.locator('#step-2 .screenshot');
  const [first, second] = await pictures.evaluateAll(items => items.map(item => item.getBoundingClientRect()));
  expect(second.top).toBeGreaterThan(first.bottom);
  await pictures.last().click();
  await expect(page.locator('dialog[open] img')).toBeInViewport();
  await page.locator('dialog[open] button').click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.locator('.guide-pagination [rel=next]').click();
  await expect(page).toHaveURL(/\/guide\/feedback\/$/);
});

test('a phone tap works before scripts arrive and the open guide survives hydration', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let resume!: () => void;
  const loading = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/assets/*.js', async route => {
    await loading;
    await route.continue();
  });
  try {
    await page.goto(guide, { waitUntil: 'commit' });
    await page.locator('.guide-toggle').click();
    await expect(page.locator('#guide-results a').first()).toBeVisible();
    await expect(page.getByRole('searchbox')).toBeDisabled();
  } finally {
    resume();
  }
  await expect(page.getByRole('searchbox')).toBeEnabled();
  await page.getByRole('searchbox').fill('Office PC');
  await expect(page.locator('#guide-results a')).toHaveCount(1);
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.locator('.guide-toggle')).toBeHidden();
  await expect(page.getByRole('searchbox')).toHaveValue('Office PC');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator('#guide-list')).toBeHidden();
});

test('without scripts desktop readers can tab to a chapter and open it', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, javaScriptEnabled: false,
    viewport: { width: 1280, height: 900 } });
  try {
    const page = await context.newPage();
    await page.goto(guide);
    await expect(page.locator('.guide-toggle')).toBeHidden();
    await page.locator('.guide-index').focus();
    await page.keyboard.press('Tab');
    await expect(page.locator('#guide-results a').first()).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/guide\/install\/$/);
  } finally {
    await context.close();
  }
});

test('without scripts the phone guide retains navigation, steps, sample text and full-size image links',
  async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false,
      viewport: { width: 375, height: 812 } });
    const page = await context.newPage();
    await page.goto(guide);
    await page.locator('.guide-toggle').click();
    await page.locator('#guide-results a[href$="/guide/send/"]').click();
    await expect(page.locator('h1')).toHaveText('设置权限并发送任务');
    await expect(page.locator('.guide-step')).toHaveCount(2);
    await expect(page.locator('.guide-example p')).toContainText('空查询');
    await expect(page.locator('.guide-example button')).toBeHidden();
    await expect(page.locator('.guide-search')).toBeHidden();
    await page.locator('#step-2 .screenshot').click();
    await expect(page).toHaveURL(/\/media\/guide-compose\.webp$/);
    await context.close();
  });
