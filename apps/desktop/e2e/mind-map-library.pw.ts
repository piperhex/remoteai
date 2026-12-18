import { expect, test, type Page } from '@playwright/test';
import { closeLibraryFile } from './library-navigation';
import { MapCatalog } from './mind-map-catalog';
import { cloudStorage, editor, editTitle, enterLibrary, mapEntry, newFile, preferences, screenshot,
  startDesktop, startWeb, waitForFiles } from './mind-map-support';

const mapId = (i: number) => '30000000-0000-4000-8000-' + String(i).padStart(12, '0');
const topic = (name: string) => ({ id: 'root', topic: name });

async function open(page: Page, name: string) {
  const map = editor(page);
  await page.locator('.mind-map-rows').getByRole('button', { name, exact: true }).click();
  await expect(map.locator('#sheets button').first()).toBeAttached();
  return map;
}

async function back(page: Page) {
  await closeLibraryFile(page);
  await waitForFiles(page);
}

test('opening Discover again in the same session resumes the file until the file is closed', async ({ page }) => {
  await preferences(page, 14, false);
  const map = await enterLibrary(page, 'local');
  await newFile(page, 'Work');
  await editTitle(page, 'Still editing');
  await page.locator('.app-sidebar').getByRole('button', { name: '发现', exact: true }).click();
  await mapEntry(page).click();
  await expect(map.locator('.me-root .text')).toHaveText('Still editing');
  await back(page);
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(1);
  await page.locator('.mind-map-heading button').first().click();
  await mapEntry(page).click();
  await waitForFiles(page);
  await expect(map.locator('.me-root')).toHaveCount(0);
});

test('existing local sheets remain one file and can be renamed without changing their contents', async ({ page }) => {
  const tree = { ...topic('迁移前的导图'), children: [{ id: 'b', topic: '折叠分支', expanded: false,
    children: [{ id: 'c', topic: '原有子节点' }] }] };
  await page.addInitScript(document => {
    if (window.top === window) localStorage.setItem('remoteai.mind-map.v1:local',
      JSON.stringify({ tree: document, dirty: false, revision: 0 }));
  }, tree);
  await preferences(page, 14, false);
  const map = await enterLibrary(page, 'local');
  await expect(page.locator('.mind-map-rows [data-file]')).toHaveCount(1);
  await screenshot(page, 'legacy');
  await open(page, '迁移前的导图');
  await expect(map.locator('.me-root .text')).toHaveText('迁移前的导图');
  await expect(map.locator('.me-tpc .text')).toHaveCount(2);
  await back(page);
  await page.locator('.mind-map-row').press('F2');
  await page.getByRole('dialog').locator('input').fill('历史导图');
  await page.getByRole('dialog').locator('input').press('Enter');
  await open(page, '历史导图');
  await map.locator('.me-epd:not(.minus)').click();
  await expect(map.locator('.me-tpc .text').filter({ hasText: '原有子节点' })).toBeVisible();
});

test('separate files can change concurrently on desktop and phone and recover from an offline restart',
  async ({ page, browser }) => {
    const cloud = new MapCatalog();
    const phone = await browser.newPage({ isMobile: true, hasTouch: true, viewport: { width: 393, height: 810 } });
    try {
      await preferences(page, 14, false);
      await preferences(phone, 18, true);
      await startDesktop(page, cloudStorage(cloud), () => ({}));
      const mobileStorage = cloudStorage(cloud);
      const title = (name: string) => [...cloud.files.values()].find(file => file.name === name)?.document?.topic;
      await startWeb(phone, mobileStorage);
      const desktopMap = await enterLibrary(page, 'local');
      for (const name of ['甲', '乙']) {
        await newFile(page, name);
        await editTitle(page, name + '的初稿');
        await expect(desktopMap.locator('#status')).toHaveText('已同步');
        await back(page);
      }
      await open(page, '甲');
      const mobile = await enterLibrary(phone, 'phone');
      await expect(phone.locator('.mind-map-rows [data-file]')).toHaveCount(2);
      await open(phone, '乙');
      await expect(mobile.locator('.me-root .text')).toHaveText('乙的初稿');
      mobileStorage.offline = true;
      await editTitle(page, '电脑上的修改');
      await expect.poll(() => title('甲')).toBe('电脑上的修改');
      await expect(desktopMap.locator('#status')).toHaveText('已同步');
      await editTitle(phone, '离线修改');
      await expect(mobile.locator('#status')).toContainText('等待同步');
      await enterLibrary(phone, 'phone');
      await expect(phone.locator('.map-notice')).toContainText('暂时无法同步');
      await screenshot(phone, 'phone-offline');
      await open(phone, '乙');
      await expect(mobile.locator('.me-root .text')).toHaveText('离线修改');
      expect(title('乙')).toBe('乙的初稿');
      mobileStorage.offline = false;
      await mobile.locator('#sync').tap();
      await expect.poll(() => title('乙')).toBe('离线修改');
      await expect(mobile.locator('#status')).toHaveText('已同步');
      await expect(mobile.locator('.conflict')).toBeHidden();
      await back(phone);
      await open(phone, '甲');
      await expect(mobile.locator('.me-root .text')).toHaveText('电脑上的修改');
      await back(page);
      await open(page, '乙');
      await expect(desktopMap.locator('.me-root .text')).toHaveText('离线修改');
    } finally { await phone.close(); }
  });

async function moveList(page: Page, touch: boolean) {
  const root = page.locator('.mind-map-rows');
  if (!touch) {
    await root.hover();
    await page.mouse.wheel(0, 50000);
    return;
  }
  const session = await page.context().newCDPSession(page);
  try {
    for (let i = 0; i < 7; i++) {
      const done = await root.evaluate(node => node.scrollHeight - node.scrollTop - node.clientHeight < 2);
      if (done) break;
      const point = (y: number) => [{ x: 165, y }];
      await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(525) });
      for (const y of [480, 340, 220, 130]) {
        await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(y) });
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await page.waitForTimeout(420);
    }
  } finally { await session.detach(); }
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  for (const dark of [false, true]) test(mode + ' scrolling and opening the last file ' + dark, async ({ page }) => {
    const mobile = mode === 'phone';
    const label = mode + (dark ? '-dark' : '-light');
    const phoneSize = dark ? { width: 320, height: 710 } : { width: 393, height: 810 };
    const desktopSize = dark ? { width: 990, height: 760 } : { width: 1440, height: 940 };
    await page.setViewportSize(mobile ? phoneSize : desktopSize);
    await preferences(page, dark ? 18 : 14, dark);
    const cloud = new MapCatalog();
    for (let i = 1; i <= 26; i++) {
      const title = 'Release ' + String(i).padStart(2, '0');
      cloud.seed(mapId(i), title, topic(title));
    }
    if (mobile || mode === 'web') await startWeb(page, cloudStorage(cloud));
    else await startDesktop(page, cloudStorage(cloud), () => ({}));
    const map = await enterLibrary(page, mode);
    const list = page.locator('.mind-map-rows');
    await expect(list.locator('[data-file]')).toHaveCount(26);
    await expect.poll(() => cloud.requests.length).toBeGreaterThan(0);
    expect(cloud.requests.length).toBeLessThan(26);
    const metrics = await list.evaluate(node => ({
      right: node.getBoundingClientRect().right, width: node.parentElement!.getBoundingClientRect().right,
      overflow: node.scrollHeight - node.clientHeight,
      horizontal: node.scrollWidth - node.clientWidth,
    }));
    expect(metrics.right).toBeCloseTo(metrics.width, 0);
    expect(metrics.horizontal).toBe(0);
    expect(metrics.overflow).toBeGreaterThan(0);
    await moveList(page, mobile);
    const last = page.locator('.mind-map-rows').getByRole('button', { name: 'Release 26', exact: true });
    await expect(last).toBeInViewport({ ratio: .98 });
    await expect(last.locator('.map-cover svg')).toHaveCount(1);
    await expect.poll(() => list.evaluate(root => {
      const area = root.getBoundingClientRect();
      return [...root.querySelectorAll('[data-file]')].every(card => {
        const rect = card.getBoundingClientRect();
        if (rect.bottom <= area.top || rect.top >= area.bottom) return true;
        return !!card.querySelector('.map-cover svg,.map-cover img')
          && !!card.querySelector('.map-options:not([hidden])');
      });
    })).toBe(true);
    await screenshot(page, label + '-last');
    await open(page, 'Release 26');
    await expect(map.locator('.me-root .text')).toHaveText('Release 26');
    await back(page);
    await expect(last).toBeInViewport({ ratio: .98 });
  });
}

test('on left and down layouts both plus buttons target the correct hierarchy and undo independently',
  async ({ page }) => {
    await preferences(page, 14, false);
    const map = await enterLibrary(page, 'local');
    for (const layout of ['both', 'down']) {
      await newFile(page, layout);
      await map.locator('#templates [data-layout=' + layout + ']').click();
      const node = map.locator('.me-main .me-tpc').first();
      await node.click();
      const sibling = node.locator('.quick-add[data-action=addSibling]');
      const child = node.locator('.quick-add[data-action=add]');
      const box = (await node.boundingBox())!, plus = (await sibling.boundingBox())!;
      if (layout === 'down') expect(plus.x).toBeGreaterThan(box.x + box.width);
      else expect(plus.y).toBeGreaterThan(box.y + box.height);
      await screenshot(page, 'local-' + layout + '-handle');
      await sibling.click();
      await expect(map.locator('#input-box')).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(map.locator('.me-main > .me-wrapper')).toHaveCount(5);
      await map.locator('#undo').click();
      await expect(map.locator('.me-main > .me-wrapper')).toHaveCount(4);
      await node.click();
      await child.click();
      await page.keyboard.press('Enter');
      await expect(map.locator('.me-main > .me-wrapper')).toHaveCount(4);
      await expect(map.locator('.me-children .me-tpc')).toHaveCount(1);
      const nested = map.locator('.me-children .quick-add[data-action=addSibling]');
      await expect(nested).toBeVisible();
      await screenshot(page, 'local-' + layout + '-nested');
      await nested.click();
      await page.keyboard.press('Enter');
      await expect(map.locator('.me-children .me-tpc')).toHaveCount(2);
      await back(page);
    }
  });
