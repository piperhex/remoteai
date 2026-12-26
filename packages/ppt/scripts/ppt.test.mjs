import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { openFrame, touchInput } from './browser.mjs';
import { buildScript } from './build.mjs';
import { legacySlideXml } from '../src/legacySlide.mjs';

const preview = await buildScript('preview');
const editor = await buildScript('editor');

test('keeps the editor out of the initial preview and ships redistribution notices', async () => {
  for (const source of [preview, editor]) assert.equal(/[ \t]+$/m.test(source), false);
  for (const source of ['@aiden0z/pptx-renderer', 'echarts', 'zrender', 'jszip']) {
    assert.ok(preview.includes('/*! ' + source + '@'));
  }
  assert.ok(!preview.includes('pptx-vanilla-viewer@'));
  for (const source of ['pptx-vanilla-viewer', 'ooxml-ui', 'ooxml-core']) {
    assert.ok(editor.includes('/*! ' + source + '@'));
  }
  await assert.rejects(buildScript('../editor'));
});

test('renders an offline preview and changes slides on the private port', async t => {
  const { page, frame, errors } = await openFrame(t, { source: preview, preview: true });
  await frame.getByText(/Milestones/).first().waitFor();
  await page.evaluate(() => window.send({ page: 2, zoom: 1.25 }));
  await frame.getByText(/Review/).first().waitFor();
  assert.equal(await page.evaluate(() => window.events.at(-1).page), 2);
  assert.deepEqual(errors, []);
});

test('only deliberate single-finger swipes request one page, including over images and the empty canvas', async t => {
  const { page, frame, errors } = await openFrame(t, { source: preview, preview: true, mobile: true });
  const { touch, drag } = await touchInput(page);
  await drag([260, 200], [230, 200]);
  await drag([210, 100], [130, 280]);
  await drag([310, 100], [90, 100], 'Cancel');
  await touch('Start', [180, 500]);
  await touch('Move', [80, 500]);
  await touch('Move', [300, 500]);
  await touch('End');
  await touch('Start', [290, 250]);
  await touch('Start', [290, 250], [200, 250]);
  await touch('Move', [190, 250], [100, 250]);
  await touch('End');
  await drag([295, 100], [80, 100]);
  await drag([60, 500], [300, 500]);
  await page.waitForFunction(() => window.events.some(e => e.step === -1));
  const steps = () => page.evaluate(() => window.events.filter(e => e.step).map(e => e.step));
  assert.deepEqual(await steps(), [1, -1]);
  await page.evaluate(() => window.send({ page: 1, zoom: 1.5 }));
  await page.waitForFunction(() => window.events.at(-1).page === 1);
  assert.ok(await frame.locator('html').evaluate(root => root.scrollWidth > root.clientWidth));
  await drag([290, 90], [90, 90]);
  await page.evaluate(() => window.send({ page: 2, zoom: 1.5 }));
  await page.waitForFunction(() => window.events.at(-1).page === 2);
  assert.deepEqual(await steps(), [1, -1]);
  assert.deepEqual(errors, []);
});

test('dragging an image in the editor moves the image and keeps the current slide', async t => {
  const { page, frame, errors } = await openFrame(t, { source: editor, mobile: true });
  const { drag } = await touchInput(page);
  const image = frame.locator('.pptxv-stage img:visible').first();
  await image.waitFor();
  const before = await image.boundingBox();
  const x = before.x + before.width * .75;
  const y = before.y + before.height / 2;
  await drag([x, y], [x - 130, y]);
  await frame.locator('.pptxv-sel-handle:visible').first().waitFor();
  assert.ok((await image.boundingBox()).x < before.x);
  assert.deepEqual(await page.evaluate(() => window.events.filter(e => e.type === 'slides').map(e => e.page)), [1]);
  assert.deepEqual(errors, []);
});

test('an editable legacy presentation swipes on the background without moving shapes or dirtying the file', async t => {
  const file = new URL('../../../apps/desktop/e2e/fixtures/milestones-legacy.ppt', import.meta.url);
  const { page, frame, errors } = await openFrame(t, { source: editor, file, mobile: true });
  const { drag } = await touchInput(page);
  const paragraphs = frame.locator('.pptxv-stage .pptxv-para:visible');
  await drag([80, 80], [300, 80]);
  await drag([300, 80], [80, 80]);
  await paragraphs.filter({ hasText: '交付清单 / Review' }).first().waitFor();
  await drag([300, 80], [80, 80]);
  await drag([80, 80], [300, 80]);
  await paragraphs.filter({ hasText: '项目进度 / Milestones' }).first().waitFor();
  const events = await page.evaluate(() => window.events);
  assert.deepEqual(events.filter(e => e.type === 'slides').map(e => e.page), [1, 2, 1]);
  assert.ok(!events.some(e => e.type === 'changed'));
  assert.deepEqual(errors, []);
});

test('only a matching zero-area image label becomes alternative text', () => {
  const image = { kind: 'picture', name: 'photo', anchor: { x: 4, y: 5, w: 100, h: 200 } };
  const label = { kind: 'shape', name: 'photo', anchor: { x: 4, y: 5, w: 0, h: 0 },
    text: { paragraphs: [{ runs: [{ text: 'one&two.png' }] }] } };
  const pic = '<p:pic><p:cNvPr id="3"/></p:pic>';
  const render = shape => shape === image ? pic : '<p:sp/>';
  const slide = shape => legacySlideXml([image, shape], render, value => value.replace('&', '&amp;'));
  assert.match(slide(label), /descr="one&amp;two.png"/);
  for (const other of [{ name: 'other' }, { anchor: image.anchor }, { actionClick: {} }, { text: undefined }]) {
    assert.equal(slide({ ...label, ...other }), pic + '<p:sp/>');
  }
});

test('converting a legacy deck preserves the chart image without a vertical filename', async t => {
  const file = new URL('../../../apps/desktop/e2e/fixtures/milestones-legacy.ppt', import.meta.url);
  const { page, frame } = await openFrame(t, { source: editor, file });
  assert.equal(await frame.getByText('preencoded.png', { exact: true }).count(), 0);
  await page.evaluate(() => window.send({ type: 'snapshot', id: 1 }));
  await page.waitForFunction(() => window.events.some(e => e.id === 1));
  const bytes = await page.evaluate(() => Array.from(window.events.find(e => e.id === 1).content));
  const parts = unzipSync(Uint8Array.from(bytes));
  assert.ok(parts['ppt/media/image1.png']);
  const slide = strFromU8(parts['ppt/slides/slide1.xml']);
  assert.doesNotMatch(slide, /<a:t>preencoded\.png/);
  assert.match(slide, /descr="preencoded\.png"/);
});

test('mobile text stays legible and Ctrl+S commits a live edit before serializing it', async t => {
  const { page, frame, errors } = await openFrame(t, { source: editor, mobile: true });
  const paragraph = frame.locator('.pptxv-para:visible').filter({ hasText: 'Milestones' }).last();
  await paragraph.dblclick();
  // The Android keyboard shrinks the editor viewport and triggers a full redraw of the stage.
  const title = frame.locator('.pptxv-stage-wrap .pptxv-para').filter({ hasText: 'Milestones' });
  await title.evaluate(el => el.setAttribute('data-before-resize', ''));
  await page.setViewportSize({ width: 390, height: 290 });
  await frame.locator('[data-before-resize]').waitFor({ state: 'detached' });
  await title.waitFor({ state: 'attached' });
  assert.equal(await title.isVisible(), false);
  assert.equal(await frame.locator('pptx-ui-compat-toasts:visible').count(), 0);
  await page.keyboard.press('Control+a');
  await page.keyboard.insertText('项目阶段 / Milestones');
  const textbox = frame.locator('[data-inline-editor][contenteditable=true]');
  assert.notEqual(await textbox.evaluate(el => getComputedStyle(el).caretColor), 'rgba(0, 0, 0, 0)');
  assert.equal(await frame.locator('.pptxv-sel-handle:visible').count(), 0);
  await page.keyboard.press('Control+s');
  await page.waitForFunction(() => window.events.some(e => e.type === 'save'));
  await page.evaluate(() => window.send({ type: 'snapshot', id: 1 }));
  await page.waitForFunction(() => window.events.some(e => e.id === 1));
  const result = await page.evaluate(() => {
    const snapshot = window.events.find(e => e.id === 1);
    return { bytes: Array.from(snapshot.content), revision: snapshot.revision };
  });
  const parts = unzipSync(Uint8Array.from(result.bytes));
  assert.match(strFromU8(parts['ppt/slides/slide1.xml']), /项目阶段/);
  await frame.locator('.pptxv-stage-wrap .pptxv-para').filter({ hasText: '项目阶段' }).waitFor();
  assert.ok(parts['ppt/slides/slide2.xml']);
  assert.ok(result.revision > 0);
  assert.deepEqual(errors, []);
});

test('rejects a snapshot when new inline input has not yet reached the slide model', async t => {
  const { page, frame } = await openFrame(t, { source: editor });
  await frame.locator('#surface').evaluate(container => {
    const target = document.createElement('div');
    target.contentEditable = 'true';
    container.append(target);
    target.focus();
    // A second editor receives input after the snapshot blurs the first one, before the writer returns.
    target.onblur = () => queueMicrotask(() => queueMicrotask(() => {
      target.textContent = 'still typing';
      target.dispatchEvent(new InputEvent('input', { bubbles: true }));
    }));
  });
  const save = async id => {
    await page.evaluate(id => window.send({ type: 'snapshot', id }), id);
    await page.waitForFunction(id => window.events.some(event => event.id === id), id);
    return page.evaluate(id => window.events.find(event => event.id === id).type, id);
  };
  assert.equal(await save(1), 'snapshotError');
  assert.equal(await save(2), 'snapshot');
});

test('opens a new offline deck and changes language and theme without replacing it', async t => {
  const { page, frame, errors } = await openFrame(t, { source: editor, file: null });
  const styles = await frame.locator('head > style').allTextContents();
  const hostStyle = styles.find(css => css.includes('--presentation-background'));
  assert.ok(hostStyle && !hostStyle.includes('\r'), 'Embedded styles should use LF on every platform');
  await page.evaluate(() => window.send({
    type: 'settings', settings: { language: 'ja', dark: true, accent: '#65d4b9', muted: '#aeb9bb', fontScale: 1.3 },
  }));
  await frame.locator('html[lang=ja][data-office-theme=dark]').waitFor({ state: 'attached' });
  assert.equal(await page.evaluate(() => window.events.filter(e => e.type === 'loaded').length), 1);
  assert.equal(await page.evaluate(() => window.events.find(e => e.type === 'slides').count), 1);
  assert.deepEqual(errors, []);
});
