import assert from 'node:assert/strict';
import { openFrame } from './browser.mjs';

const steps = page => page.evaluate(() => window.events.filter(event => event.step).map(event => event.step));

export async function checkPreviewWheel(t, source) {
  const { page, frame, errors } = await openFrame(t, { source, preview: true });
  const paper = frame.locator('#paper');
  const result = await paper.evaluate(element => {
    const wheel = overrides => !element.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: 120, ...overrides,
    }));
    const ignored = [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true },
      { deltaX: 160 }, { deltaY: 0 }, { buttons: 1 }];
    const passedThrough = ignored.every(options => !wheel(options));
    // Include small touchpad deltas, the momentum tail and immediate reversals in one burst.
    const pixels = [-4, 12, 12, 12, 120, 60, 25, 3].every(deltaY => wheel({ deltaY }));
    const line = wheel({ deltaMode: WheelEvent.DOM_DELTA_LINE, deltaY: -1 });
    const page = wheel({ deltaMode: WheelEvent.DOM_DELTA_PAGE, deltaY: 1 });
    return { passedThrough, pixels, line, page };
  });
  assert.deepEqual(result, { passedThrough: true, pixels: true, line: true, page: true });
  await page.evaluate(() => window.send({ page: 2, zoom: 1 }));
  await frame.getByText(/Review/).first().waitFor();
  await page.waitForFunction(() => window.events.at(-1).page === 2);
  assert.deepEqual(await steps(page), [1, -1, 1]);
  await page.setViewportSize({ width: 640, height: 742 });
  await page.mouse.move(300, 600);
  await page.mouse.wheel(0, -100);
  await page.waitForFunction(() => window.events.at(-1).step === -1);
  assert.deepEqual(await steps(page), [1, -1, 1, -1]);
  assert.deepEqual(errors, []);
}

export async function checkZoomedWheel(t, source) {
  const { page, errors } = await openFrame(t, { source, preview: true });
  const [frame] = page.mainFrame().childFrames();
  await page.evaluate(() => window.send({ page: 1, zoom: 1.5 }));
  await frame.waitForFunction(() => document.documentElement.scrollHeight > innerHeight);
  await page.mouse.move(360, 260);
  await page.mouse.wheel(0, 600);
  await frame.waitForFunction(() => {
    const root = document.documentElement;
    return root.scrollTop + root.clientHeight >= root.scrollHeight - 1;
  });
  // Start a fresh wheel gesture at the bottom, then simulate the host resetting scroll on the new slide.
  await page.waitForTimeout(200);
  assert.deepEqual(await steps(page), []);
  const canceled = await frame.evaluate(() => {
    const wheel = () => !document.body.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true, cancelable: true, deltaY: 100,
    }));
    const atEdge = wheel();
    window.scrollTo(0, 0);
    return [atEdge, wheel()];
  });
  assert.deepEqual(canceled, [true, true]);
  await page.waitForFunction(() => window.events.at(-1).step === 1);
  assert.deepEqual(await steps(page), [1]);
  assert.deepEqual(errors, []);
}

export async function checkEditorWheel(t, source) {
  const file = new URL('../../../apps/desktop/e2e/fixtures/milestones-legacy.ppt', import.meta.url);
  const { page, frame, errors } = await openFrame(t, { source, file });
  const thumbnail = frame.locator('.pptxv-thumbs .pptxv-thumb').first();
  const paragraphs = frame.locator('.pptxv-viewport .pptxv-para:visible');
  const first = paragraphs.filter({ hasText: 'Milestones' }).first();
  await thumbnail.hover();
  await page.mouse.wheel(0, 100);
  await first.hover();
  await page.mouse.wheel(0, 100);
  await paragraphs.filter({ hasText: '交付清单 / Review' }).first().waitFor();
  await page.mouse.wheel(0, -100);
  await first.dblclick();
  const input = frame.locator('[data-inline-editor]');
  await input.waitFor();
  await frame.locator('.pptxv-viewport').dispatchEvent('wheel', { deltaY: 120 });
  await input.dispatchEvent('wheel', { deltaY: 120 });
  assert.ok(await input.isVisible());
  const events = await page.evaluate(() => window.events);
  assert.deepEqual(events.filter(event => event.type === 'slides').map(event => event.page), [1, 2, 1]);
  assert.ok(!events.some(event => event.type === 'changed'));
  assert.deepEqual(errors, []);
}
