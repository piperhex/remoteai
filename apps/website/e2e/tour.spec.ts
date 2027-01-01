import { expect, test, type Page } from '@playwright/test';
import { basePath } from '../scripts/site.config.mjs';

async function checkPlayback(page: Page, offset: number, language: string) {
  const player = page.locator('video');
  await expect.poll(() => player.evaluate((video: HTMLVideoElement) => ({
    playing: !video.paused && video.readyState >= 2,
    duration: Math.round(video.duration),
    captions: Array.from(video.textTracks).filter(track => track.mode === 'showing'
      && track.activeCues?.length).map(track => track.language),
  }))).toEqual({ playing: true, duration: 40, captions: [language] });
  const time = await player.evaluate((video: HTMLVideoElement) => video.currentTime);
  expect(time).toBeGreaterThanOrEqual(offset);
  expect(time).toBeLessThan(offset + 7);
  await expect(player).toBeInViewport();
}

test('the cover defers video downloads, starts playback and jumps to the phone chapter', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => { if (/\.(webm|mp4)$/.test(request.url())) requests.push(request.url()); });
  await page.goto('./');
  const cover = page.locator('.tour-play');
  await expect(cover).toBeVisible();
  expect(requests).toEqual([]);
  await cover.click();
  await checkPlayback(page, 0, 'zh-CN');
  expect(requests.length).toBeGreaterThan(0);
  await page.locator('.chapters a').nth(3).click();
  await checkPlayback(page, 28, 'zh-CN');
  await expect(page.locator('.chapters [aria-current="time"]')).toContainText('用手机继续对话');
  await page.locator('.chapters .text-link').click();
  await expect(page).toHaveURL(/\/demo\/$/);
  await expect(page.locator('.chapters p')).toHaveCount(4);
  await expect(page.getByRole('link', { name: /下载视频/ })).toHaveAttribute('download', '');
});

test('mobile demo links play the requested segment and preserve a shareable address', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('./');
  await page.locator('.hero').getByRole('link', { name: /观看演示/ }).click();
  await expect(page).toHaveURL(/\/demo\/\?t=0$/);
  await checkPlayback(page, 0, 'zh-CN');
  await page.locator('.chapters a').nth(2).click();
  await checkPlayback(page, 17, 'zh-CN');
  await expect(page).toHaveURL(/\/demo\/\?t=17$/);
  await page.reload();
  await checkPlayback(page, 17, 'zh-CN');
  await page.goto('demo/?t=999');
  await expect(page.locator('.tour-play')).toBeVisible();
});

test('the four local caption tracks follow the page language and WebM works independently', async ({ page }) => {
  for (const [prefix, tag] of [['', 'zh-CN'], ['en/', 'en'], ['ru/', 'ru'], ['ja/', 'ja']]) {
    await page.goto(`${prefix}demo/?t=8`);
    await checkPlayback(page, 8, tag);
    await expect(page.locator('track')).toHaveCount(4);
    await expect(page.locator('.chapters [aria-current="time"]'))
      .toHaveAttribute('href', `${basePath}${prefix}demo/?t=8`);
  }
  await page.locator('video').evaluate(async (video: HTMLVideoElement) => {
    video.src = video.querySelector('source[src$=".webm"]')!.getAttribute('src')!;
    await video.play();
  });
  await checkPlayback(page, 0, 'ja');
});

test('a silent tour starts with captions and remembers changes across chapter jumps', async ({ page }) => {
  // Simulate a browser that leaves even the default track disabled before hydration.
  await page.addInitScript(() => {
    document.addEventListener('readystatechange', () => {
      if (document.readyState !== 'interactive') return;
      const player = document.querySelector('video');
      if (player) for (const track of player.textTracks) track.mode = 'disabled';
    });
  });
  await page.goto('en/demo/');
  await page.locator('.tour-play').click();
  await checkPlayback(page, 0, 'en');
  const player = page.locator('video');
  await player.evaluate((video: HTMLVideoElement) => {
    for (const track of video.textTracks) track.mode = track.language === 'ja' ? 'showing' : 'disabled';
    video.pause();
  });
  await page.locator('.chapters a').nth(1).click();
  await checkPlayback(page, 8, 'ja');
  await player.evaluate((video: HTMLVideoElement) => {
    for (const track of video.textTracks) track.mode = 'disabled';
    video.pause();
  });
  await page.locator('.chapters a').nth(2).click();
  await expect(page.locator('.chapters [aria-current="time"]')).toHaveAttribute('href', `${basePath}en/demo/?t=17`);
  expect(await player.evaluate((video: HTMLVideoElement) =>
    Array.from(video.textTracks).every(track => track.mode === 'disabled'))).toBe(true);
});

test('seeking to an exact cut shows only the new caption', async ({ page }) => {
  await page.goto('demo/?t=0');
  await checkPlayback(page, 0, 'zh-CN');
  const player = page.locator('video');
  for (const time of [4, 8, 12, 17, 22, 28, 32]) {
    const starts = await player.evaluate(async (video: HTMLVideoElement, time) => {
      video.pause();
      const ready = new Promise(resolve => video.addEventListener('seeked', resolve, { once: true }));
      video.currentTime = time;
      await ready;
      return Array.from(video.textTracks[0].activeCues ?? []).map(cue => cue.startTime);
    }, time);
    expect(starts).toEqual([time]);
  }
});

test('screenshots open the correct full-size preview and restore focus on close', async ({ page }) => {
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto('./');
    for (const [selector, name] of [['.hero-desktop', 'review'], ['.hero-phone', 'phone']]) {
      const trigger = page.locator(`${selector} .screenshot`);
      await trigger.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('img')).toHaveAttribute('src', `${basePath}media/${name}.webp`);
      await expect(dialog.getByRole('link')).toHaveAttribute('href', `${basePath}media/${name}.webp`);
      if (width === 1440) await page.keyboard.press('Escape');
      else await dialog.getByRole('button', { name: '关闭预览' }).click();
      await expect(dialog).toBeHidden();
      await expect(trigger).toBeFocused();
    }
  }
});

test('the mobile menu can be dismissed and opens the product tour', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('ja/');
  const menu = page.locator('.mobile-menu');
  const toggle = menu.locator('summary');
  await toggle.click();
  await expect(menu.locator('nav')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toggle).toBeFocused();
  await expect(menu.locator('nav')).toBeHidden();
  await toggle.click();
  await page.locator('.language-switch summary').click();
  await expect(menu.locator('nav')).toBeHidden();
  await toggle.click();
  await expect(page.locator('.language-options')).toBeHidden();
  await menu.getByRole('link', { name: '製品デモ' }).click();
  await expect(page).toHaveURL(/\/ja\/demo\/$/);
});
