import assert from 'node:assert/strict';
import { unzipSync, zipSync } from 'fflate';
import { openFrame, touchInput } from './browser.mjs';

// Generate a short, silent clip from a local canvas. No screen, camera or network access.
async function makeClip(page) {
  const bytes = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 160;
    canvas.height = 90;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(12);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/webm;codecs=vp8' });
    const chunks = [];
    recorder.ondataavailable = event => chunks.push(event.data);
    const stopped = new Promise(resolve => { recorder.onstop = resolve; });
    recorder.start();
    for (let step = 0; step < 14; step++) {
      context.fillStyle = '#087f65';
      context.fillRect(0, 0, 10 + step * 10, 90);
      await new Promise(resolve => setTimeout(resolve, 90));
    }
    recorder.stop();
    await stopped;
    stream.getTracks().forEach(track => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  });
  return Buffer.from(bytes);
}

async function player(t, source, file) {
  const { page, frame, errors } = await openFrame(t, { source, file, mobile: true });
  t.after(() => assert.deepEqual(errors, []));
  const close = frame.getByText('全部关闭', { exact: true });
  const action = id => frame.locator('[data-mobile-action=' + id + ']');
  await action('slides').waitFor();
  if (await close.isVisible()) await close.click();
  const policy = await frame.locator('meta[http-equiv=Content-Security-Policy]').getAttribute('content');
  assert.match(policy, /media-src blob:;/);
  assert.match(policy, /connect-src 'none'/);
  const video = frame.locator('.pptxv-viewport .pptxv-stage video');
  const dock = frame.locator('.presentation-media-controls');
  const play = dock.locator('button').first();
  const playAndPause = async () => {
    await play.tap();
    await frame.locator('.presentation-media-controls.is-playing').waitFor();
    assert.equal(await video.evaluate(media => media.paused), false);
    await play.tap();
    await frame.locator('.presentation-media-controls.is-playing').waitFor({ state: 'hidden' });
    assert.equal(await video.evaluate(media => media.paused), true);
  };
  return { page, frame, video, dock, action, playAndPause };
}

async function checkObjectMenu({ page, frame, video }) {
  const { touch } = await touchInput(page);
  const box = await video.boundingBox();
  const x = box.x + box.width * .4;
  const y = box.y + box.height * .4;
  const items = frame.locator('[role=menuitem]:visible');
  await touch('Start', [x, y]);
  await items.first().waitFor();
  await touch('End');
  const actions = await items.allTextContents();
  assert.ok(actions.includes('剪切'));
  await page.keyboard.press('Escape');
  await items.first().waitFor({ state: 'hidden' });
  // The viewer suppresses the OS-generated duplicate context menu for 800 ms.
  await page.waitForTimeout(850);
  await page.mouse.click(x, y, { button: 'right' });
  await items.first().waitFor();
  assert.deepEqual(await items.allTextContents(), actions);
  await page.keyboard.press('Escape');
}

export async function checkEmbeddedMedia(t, editor) {
  const { page, frame, video, dock, action, playAndPause } = await player(t, editor);
  const buffer = await makeClip(page);
  await action('insert').tap();
  const chooser = page.waitForEvent('filechooser');
  await frame.locator('[data-insert-control="insert.media.media"]:visible').tap();
  await (await chooser).setFiles({ name: 'local.webm', mimeType: 'video/webm', buffer });
  await dock.waitFor();
  const controls = await dock.locator('button,input').evaluateAll(nodes => nodes.map(node => {
    const { width, height } = node.getBoundingClientRect();
    return width >= 44 && height >= 44 && node.hasAttribute('aria-label');
  }));
  assert.deepEqual(controls, [true, true, true]);
  await playAndPause();
  const volume = dock.locator('button').last();
  await volume.tap();
  assert.equal(await video.evaluate(media => media.muted), true);
  await dock.locator('button[aria-pressed=true]').waitFor();
  await dock.locator('input:enabled').tap();
  const position = await video.evaluate(media => media.currentTime / media.duration);
  assert.ok(Math.abs(position - .5) < .05);
  for (const id of ['comments', 'notes']) {
    await action(id).tap();
    await dock.waitFor({ state: 'hidden' });
    await action(id).tap();
    await dock.waitFor();
  }

  await page.evaluate(() => window.send({ type: 'snapshot', id: 1 }));
  await page.waitForFunction(() => window.events.some(event => event.id === 1));
  const file = Uint8Array.from(await page.evaluate(() => Array.from(window.events.find(event => event.id === 1).content)));
  const parts = unzipSync(file);
  assert.ok(Object.keys(parts).some(name => name.startsWith('ppt/media/') && buffer.equals(parts[name])));

  const opened = await player(t, editor, file);
  await opened.frame.locator('.pptxv-viewport video[src^="blob:"]:not([poster])').waitFor();
  await opened.video.tap();
  await opened.dock.waitFor();
  // A redraw used to turn a quick tap into a long press after half a second.
  await opened.page.waitForTimeout(600);
  assert.equal(await opened.frame.locator('[role=menu]:visible').count(), 0);
  await opened.playAndPause();
  assert.equal(await opened.video.evaluate(media => media.videoWidth), 160);
  await opened.page.setViewportSize({ width: 640, height: 305 });
  // Fit-to-window replaces the player. Wait for a reachable button and measure both boxes in one frame.
  await opened.dock.locator('button').first().tap({ trial: true });
  assert.ok(await opened.dock.evaluate(node => {
    const stage = node.ownerDocument.querySelector('.pptxv-viewport .pptxv-stage');
    return node.getBoundingClientRect().top >= stage.getBoundingClientRect().bottom;
  }));
  await opened.page.setViewportSize({ width: 1110, height: 740 });
  await opened.frame.locator('.pptxv-viewport [data-pptx-media-bar] button').first().waitFor();
  await opened.page.setViewportSize({ width: 320, height: 620 });
  await opened.dock.waitFor();
  await opened.page.evaluate(() => window.send({ type: 'next' }));
  await opened.dock.waitFor({ state: 'detached' });
  await opened.page.evaluate(() => window.send({ type: 'previous' }));
  await opened.video.waitFor();
  await checkObjectMenu(opened);
  assert.equal(await opened.page.evaluate(() => window.events.some(event => event.type === 'changed')), false);

  // Preserve an authored cover, even on a device that cannot decode the clip.
  const images = Object.keys(parts).filter(name => name.startsWith('ppt/media/') && name.endsWith('.png'));
  const width = name => Buffer.from(parts[name]).readUInt32BE(16); // PNG IHDR width
  const cover = images.find(name => width(name) > 1);
  const placeholder = images.find(name => width(name) === 1);
  const clip = Object.keys(parts).find(name => name.endsWith('.webm'));
  assert.ok(cover && placeholder && clip);
  parts[placeholder] = parts[cover];
  parts[clip] = new Uint8Array([1, 2, 3]);
  const broken = await player(t, editor, zipSync(parts));
  await broken.video.tap();
  await broken.dock.locator('[role=status]:visible').waitFor();
  assert.equal(await broken.dock.locator('button:visible').count(), 0);
  assert.match(await broken.video.getAttribute('poster'), /^blob:/);
}
