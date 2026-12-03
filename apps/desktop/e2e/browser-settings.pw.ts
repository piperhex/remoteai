import { expect, test, type Locator, type Page } from '@playwright/test';

for (const mode of ['local', 'remote', 'web']) for (const enlarged of [false, true]) {
  test(`${mode} search engine ${enlarged ? 'dark enlarged narrow' : 'light default wide'}`, async ({ page }, info) => {
    await page.setViewportSize({ width: enlarged ? 1000 : 1440, height: 900 });
    await page.route(/^https:\/\/(www\.google\.com|www\.baidu\.com|www\.bing\.com|duckduckgo\.com)/,
      route => route.fulfill({ contentType: 'text/html', body: '<h1>Search result fixture</h1>' }));
    const entry = `/e2e/browser-bookmarks-harness.html?mode=${mode}${enlarged ? '&dark=1&font=20' : ''}`;
    await page.goto(entry, { waitUntil: 'domcontentloaded' });
    const browser = page.locator('.pm-browser');
    const address = browser.getByLabel('页面地址', { exact: true });
    const settings = browser.getByRole('button', { name: '浏览器设置', exact: true });
    await address.fill('默认搜索 测试'); await address.press('Enter');
    await expect(address).toHaveValue('https://www.google.com/search?q=%E9%BB%98%E8%AE%A4%E6%90%9C%E7%B4%A2+%E6%B5%8B%E8%AF%95');
    await expect(browser.locator('iframe').contentFrame().getByRole('heading')).toHaveText('Search result fixture');
    await settings.click();
    const quickAdd = page.locator('.browser-bookmark-settings-popup').getByRole('button', { name: '添加书签', exact: true });
    await quickAdd.click(); await expect(quickAdd).toBeDisabled();
    await expect(page.getByRole('dialog', { name: '添加书签' })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`${mode}-${enlarged ? 'dark-20px' : 'light-14px'}-quick-bookmark.png`),
      animations: 'disabled' });
    await settings.click();
    for (const [name, engine, host] of [['百度', 'baidu', 'www.baidu.com'], ['必应', 'bing', 'www.bing.com'],
      ['DuckDuckGo', 'duckduckgo', 'duckduckgo.com']]) {
      await settings.click();
      await page.getByRole('button', { name: /默认搜索引擎/ }).click({ position: { x: 14, y: 12 } });
      if (engine === 'baidu') await page.screenshot({
        path: info.outputPath(`${mode}-${enlarged ? 'dark-20px' : 'light-14px'}-options.png`), animations: 'disabled',
      });
      await page.getByRole('menuitem', { name, exact: true }).click();
      await expect(page.getByRole('menuitem', { name, exact: true })).toBeHidden();
      expect(await page.evaluate(() => localStorage.getItem('remoteai:browser-search-engine'))).toBe(engine);
      await page.screenshot({ path: info.outputPath(`${mode}-${enlarged ? 'dark-20px' : 'light-14px'}-${engine}.png`),
        animations: 'disabled' });
      await settings.click();
      await address.fill('ports & 中文'); await address.press('Enter');
      const url = new URL(await address.inputValue());
      expect(url.hostname).toBe(host);
      expect(url.searchParams.get(engine === 'baidu' ? 'wd' : 'q')).toBe('ports & 中文');
    }
    await page.reload({ waitUntil: 'domcontentloaded' }); await settings.click();
    await expect(page.locator('.browser-bookmark-settings-popup')).toContainText('DuckDuckGo');
    await settings.click();
    await address.fill('http://127.0.0.1:18306'); await address.press('Enter');
    await expect(address).toHaveValue('http://127.0.0.1:18306/');
  });
}

for (const mode of ['local', 'remote', 'web']) for (const enlarged of [false, true]) {
  test(`${mode} manages custom search engines ${enlarged ? 'dark narrow' : 'light wide'}`, async ({ page }, info) => {
    await page.setViewportSize({ width: enlarged ? 1000 : 1440, height: 900 });
    const entry = `/e2e/browser-bookmarks-harness.html?mode=${mode}${enlarged ? '&dark=1&font=20' : ''}`;
    await page.route('https://search.example.test/**', route => route.fulfill({ body: 'Search results' }));
    await page.goto(entry, { waitUntil: 'domcontentloaded' });
    const settings = page.getByRole('button', { name: '浏览器设置', exact: true });
    const row = page.getByRole('button', { name: /默认搜索引擎/ });
    const manage = page.getByRole('menuitem', { name: '搜索引擎管理' });
    const section = page.getByRole('region', { name: '搜索引擎管理' });
    const screenshot = (state: string) => page.screenshot({
      path: info.outputPath(`${mode}-${enlarged ? 'dark-20px' : 'light-14px'}-${state}.png`), animations: 'disabled',
    });
    await settings.click();
    await expect(row).toBeVisible();
    await expect(page.locator('.browser-bookmark-settings')).not.toContainText('浏览器设置');
    await screenshot('settings');
    await row.getByText('默认搜索引擎').click();
    await expect(page.getByRole('menuitem').last()).toHaveText('搜索引擎管理');
    await expect(manage).toBeVisible();
    const menu = page.getByRole('menu').filter({ has: manage });
    expect(await menu.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    await screenshot('dropdown');
    await manage.click();
    await expect(page.getByRole('tab')).toHaveCount(2);
    await expect(section.getByText('内置', { exact: true })).toHaveCount(4);
    await expect(section.getByRole('button', { name: /删除/ })).toHaveCount(0);
    expect(await section.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
    await section.getByRole('button', { name: '添加搜索引擎' }).click();
    await section.getByLabel('名称').fill('Atlas');
    await section.getByLabel('搜索网址').fill('https://search.example.test/');
    await section.getByRole('button', { name: '添加搜索引擎' }).click();
    await expect(section.getByRole('alert')).toBeVisible();
    await section.getByLabel('搜索网址').fill('https://search.example.test/?query=%s');
    await screenshot('add');
    await section.getByRole('button', { name: '添加搜索引擎' }).click();
    await expect(section.getByRole('button', { name: '删除「Atlas」' })).toBeVisible();
    await screenshot('manager');
    await page.getByRole('tab').first().click();
    await settings.click(); await row.getByText('谷歌').click();
    await page.getByRole('menuitem', { name: 'Atlas' }).click();
    await settings.click();
    const address = page.getByLabel('页面地址', { exact: true });
    await address.fill('中文 & docs'); await address.press('Enter');
    await expect(address).toHaveValue(`https://search.example.test/?query=${encodeURIComponent('中文 & docs')}`);
    await settings.click(); await row.click(); await manage.click();
    await expect(page.getByRole('tab')).toHaveCount(2);
    await page.reload(); await settings.click(); await expect(row).toContainText('Atlas');
    await row.click(); await manage.click(); await section.getByRole('button', { name: '删除「Atlas」' }).click();
    await expect(section.getByText('Atlas', { exact: true })).toHaveCount(0);
    await settings.click(); await expect(row).toContainText('谷歌');
    await page.evaluate(() => {
      const custom = Array.from({ length: 30 }, (_, i) => ({
        id: `custom-${i}`, name: `Atlas ${i}`, template: `https://search.example.test/${i}?q=%s`,
      }));
      localStorage.setItem('remoteai:browser-search-engine', JSON.stringify({ selected: 'google', custom }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' }); await settings.click(); await row.click();
    await scrollToLastItem(page, menu);
    await expect(manage).toBeInViewport();
    await screenshot('dropdown-overflow');
    await manage.click(); await scrollToLastItem(page, section);
    await expect(section.getByRole('button', { name: '删除「Atlas 29」' })).toBeInViewport();
    await screenshot('manager-overflow');
  });
}

async function scrollToLastItem(page: Page, viewport: Locator) {
  expect(await viewport.evaluate(el => el.scrollHeight > el.clientHeight)).toBe(true);
  expect(await viewport.evaluate(el => getComputedStyle(el, '::-webkit-scrollbar').width)).toBe('8px');
  await viewport.hover(); await page.mouse.wheel(0, 5000);
  await expect.poll(() => viewport.evaluate(el => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
}

for (const mode of ['local', 'remote', 'web']) {
  test(`${mode} numeric searches never navigate to normalized IP addresses`, async ({ page }, info) => {
    const navigations: string[] = [];
    await page.route('https://www.google.com/search?*', route => {
      navigations.push(route.request().url());
      return route.fulfill({ contentType: 'text/html', body: '<h1>Numeric search result</h1>' });
    });
    await page.goto(`/e2e/browser-bookmarks-harness.html?mode=${mode}`, { waitUntil: 'domcontentloaded' });
    const address = page.getByLabel('页面地址', { exact: true });
    for (const query of ['666', '664656', '666']) {
      await address.fill(query); await address.press('Enter');
      await expect(address).toHaveValue(`https://www.google.com/search?q=${query}`);
      await expect(page.locator('iframe').contentFrame().getByRole('heading')).toHaveText('Numeric search result');
    }
    // Observe beyond navigation completion to catch an unintended repeated load.
    await page.waitForTimeout(1500);
    expect(navigations).toEqual(['666', '664656', '666'].map(query => `https://www.google.com/search?q=${query}`));
    await page.screenshot({ path: info.outputPath(`${mode}-numeric-search-666.png`) });
  });
}
