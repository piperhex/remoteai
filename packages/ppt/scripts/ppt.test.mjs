import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { openFrame } from './browser.mjs';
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
