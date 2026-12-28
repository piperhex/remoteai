import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { openFrame, touchInput } from './browser.mjs';
import { buildScript } from './build.mjs';
import { checkEmbeddedMedia } from './embeddedMedia.mjs';
import { checkEditorWheel, checkPreviewWheel, checkZoomedWheel } from './slideWheel.mjs';
import { legacySlideXml } from '../src/legacySlide.mjs';

const preview = await buildScript('preview');
const editor = await buildScript('editor');

async function compact(t, mobile = true) {
  const { page, frame, errors } = await openFrame(t, { source: editor, mobile });
  if (!mobile) await page.setViewportSize({ width: 620, height: 780 });
  const action = id => frame.locator('[data-mobile-action="' + id + '"]');
  await action('slides').waitFor();
  const close = frame.getByText('全部关闭', { exact: true });
  if (await close.isVisible()) await close.click();
  const sheet = frame.locator('.pptxv-mobile-sheet-body');
  const image = frame.locator('.pptxv-stage img:visible').first();
  const selected = () => frame.locator('pptx-ui-mobile-bar button[aria-pressed=true]')
    .evaluateAll(buttons => buttons.map(button => button.dataset.mobileAction));
  t.after(() => assert.deepEqual(errors, []));
  return { page, frame, action, sheet, image, selected };
}

test('compact slide and insert pickers support touch, nested menus and keyboard dismissal', async t => {
  const { page, frame, sheet, action, selected } = await compact(t);
  await action('slides').tap();
  const slides = sheet.locator('.pptxv-mobile-slide-list button');
  assert.equal(await slides.first().getAttribute('aria-current'), 'true');
  await slides.last().tap();
  await page.waitForFunction(() => window.events.some(e => e.type === 'slides' && e.page === 2));
  assert.deepEqual(await selected(), []);
  await action('slides').tap();
  assert.equal(await slides.last().getAttribute('aria-current'), 'true');
  await action('insert').tap();
  assert.deepEqual(await selected(), ['insert']);
  const picker = sheet.locator('pptx-ui-mobile-insert');
  assert.equal(await picker.locator('.tile:visible').count(), 26);
  const tile = id => picker.locator('[data-insert-control="insert.' + id + '"]');
  const menus = ['illustrations.shapes', 'images.screenshot', 'tables.table', 'illustrations.chart', 'slides.newSlide'];
  for (const id of menus) {
    await tile(id).tap();
    await picker.locator('.head').waitFor();
    assert.equal(await sheet.evaluate(el => el.scrollTop), 0);
    await picker.locator('.back').tap();
  }
  const zoom = tile('links.zoom');
  await zoom.press('Enter');
  await page.keyboard.press('Escape');
  assert.ok(await zoom.evaluate(el => el.matches(':focus')));
  await page.keyboard.press('Escape');
  assert.deepEqual(await selected(), []);
  assert.ok(await action('insert').evaluate(el => el.matches(':focus')));
  await action('insert').tap();
  await tile('illustrations.shapes').tap();
  await picker.locator('.shape').first().tap();
  await page.waitForFunction(() => window.events.some(e => e.type === 'changed'));
  assert.deepEqual(await selected(), []);
  await action('slides').tap();
  await frame.locator('.presentation-sheet-close').tap();
  assert.deepEqual(await selected(), []);
});

test('the sidebar keeps selection and focus while editing picture controls and changing tabs', async t => {
  const { page, sheet, action, image, selected } = await compact(t, false);
  await image.click();
  await action('inspector').press('Enter');
  const tabs = sheet.getByRole('tab');
  assert.equal(await tabs.count(), 2);
  await tabs.last().press('ArrowLeft');
  const layers = sheet.locator('.pptxv-inspector-layer-label:visible');
  assert.match(await layers.last().textContent(), /Milestones/);
  assert.match(await layers.first().textContent(), /图片/);
  await page.keyboard.press('ArrowRight');
  const ranges = sheet.locator('input[type=range]:visible');
  const tracks = () => ranges.evaluateAll(fields => fields.map(field => field.style.getPropertyValue('--progress')));
  const initial = ['50%', '50%', '50%', '0%', '0%', '0%', '0%', '0%', '0%'];
  assert.deepEqual(await tracks(), initial);
  const brightness = sheet.locator('[data-testid=picture-brightness]');
  await brightness.focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  assert.ok(await brightness.evaluate(el => el === document.activeElement));
  assert.equal(await brightness.inputValue(), '2');
  assert.equal((await tracks())[0], '51%');
  await page.evaluate(() => window.send({ type: 'undo' }));
  await sheet.getByText('1%', { exact: true }).first().waitFor();
  assert.equal(await brightness.inputValue(), '1');
  await brightness.press('Home');
  assert.equal((await tracks())[0], '0%');
  for (let i = 1; i < 5; i++) await ranges.nth(i).press('End');
  assert.deepEqual((await tracks()).slice(1, 5), Array(4).fill('100%'));
  const grayscale = sheet.locator('[data-testid=picture-grayscale]');
  await grayscale.click();
  assert.equal(await grayscale.getAttribute('aria-checked'), 'true');
  await sheet.getByRole('button', { name: '重置图片' }).click();
  assert.deepEqual(await tracks(), initial);
  const field = sheet.locator('textarea[data-testid=element-alt-text]:visible');
  await field.fill('');
  await field.pressSequentially('Chart');
  assert.equal(await field.inputValue(), 'Chart');
  await page.setViewportSize({ width: 1130, height: 780 });
  await sheet.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 620, height: 780 });
  await action('inspector').waitFor();
  assert.deepEqual(await selected(), []);
});

test('dragging a picture slider previews changes and creates one undo step on release', async t => {
  const { page, frame, sheet, image, action, selected } = await compact(t);
  const { touch, drag } = await touchInput(page);
  const changes = () => page.evaluate(() => window.events.filter(event => event.type === 'changed'));
  const filter = () => image.evaluate(el => el.style.filter);
  const brightness = sheet.locator('[data-testid=picture-brightness]');
  await image.tap();
  await action('inspector').tap();
  await brightness.waitFor();
  await sheet.evaluate(el => Promise.all(el.closest('.pptxv-mobile-sheet').getAnimations().map(a => a.finished)));
  const box = await brightness.boundingBox();
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await touch('Start', [x, y]);
  await touch('Move', [x + 35, y]);
  await touch('Move', [x + 60, y]);
  const previewed = await filter();
  assert.match(previewed, /brightness\(1\./);
  assert.deepEqual(await changes(), []);
  await touch('End');
  await page.waitForFunction(() => window.events.some(e => e.type === 'changed'));
  assert.equal(await filter(), previewed);
  assert.equal((await changes()).length, 1);
  await page.evaluate(() => window.send({ type: 'undo' }));
  await page.waitForFunction(() => window.events.some(e => e.type === 'changed' && !e.undo));
  assert.equal(await brightness.inputValue(), '0');
  assert.equal(await filter(), '');
  const handle = await frame.locator('.pptxv-mobile-sheet-header').boundingBox();
  await drag([195, handle.y + 10], [195, handle.y + 148]);
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(await selected(), []);
});

test('all nine picture previews match the saved adjustment and clear on undo', async t => {
  const { image, action, page, sheet } = await compact(t);
  await image.tap();
  await action('inspector').tap();
  const controls = sheet.locator('input[type=range]:visible');
  assert.equal(await controls.count(), 9);
  const style = () => image.evaluate(el => {
    const { filter, opacity, transform, transformOrigin } = el.style;
    const svg = el.parentElement.querySelector('filter');
    const effect = svg && filter.includes('#' + svg.id)
      ? svg.querySelector('feFuncR').getAttribute('tableValues') : filter;
    return { effect, opacity, transform, transformOrigin };
  });
  const initial = await style();
  for (const slider of await controls.all()) {
    const id = await slider.getAttribute('data-testid');
    await slider.evaluate(el => {
      el.value = '65';
      el.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const live = await style();
    assert.notDeepEqual(live, initial, id);
    await slider.dispatchEvent('change');
    await page.waitForFunction(() => window.events.findLast(event => event.type === 'changed')?.undo);
    assert.deepEqual(await style(), live, id);
    await page.evaluate(() => window.send({ type: 'undo' }));
    await page.waitForFunction(() => window.events.findLast(event => event.type === 'changed')?.redo);
    assert.deepEqual(await style(), initial, id);
  }
});

test('Insert opens the same comment editor and fields stay visible above the keyboard', async t => {
  const { page, frame, sheet, action, selected } = await compact(t);
  await action('insert').tap();
  await sheet.locator('[data-insert-control="insert.comments.comment"]').tap();
  assert.deepEqual(await selected(), ['comments']);
  const field = sheet.locator('.pptxv-mobile-comment-add textarea');
  assert.ok(await field.evaluate(el => el.matches(':focus')));
  assert.ok(await sheet.locator('button').last().isDisabled());
  await field.fill('请确认日期');
  await page.evaluate(() => window.send({
    type: 'settings',
    settings: { language: 'zh-CN', dark: true, accent: '#65d4b9', muted: '#aeb9bb', fontScale: 24 / 14 },
  }));
  const visible = async editor => {
    await page.setViewportSize({ width: 320, height: 290 });
    await editor.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const area = await editor.boundingBox();
    const bar = await action('notes').boundingBox();
    assert.ok(area.y >= 0 && area.y + area.height <= bar.y);
  };
  await visible(field);
  assert.equal(await field.inputValue(), '请确认日期');
  await page.setViewportSize({ width: 390, height: 742 });
  await action('notes').tap();
  const rich = frame.locator('.pptxv-notes-rich-editor');
  if (!await rich.isVisible()) await frame.locator('[data-notes-control=toggleRich]').tap();
  await rich.fill('会议纪要');
  await visible(rich);
  assert.equal(await rich.textContent(), '会议纪要');
  assert.ok(await rich.evaluate(el => el.matches(':focus')));
});

test('comments survive keyboard resizing and appearance changes and support all three edit actions', async t => {
  const { page, sheet, frame, action } = await compact(t);
  await action('comments').tap();
  const add = sheet.locator('.pptxv-mobile-comment-add');
  const field = add.locator('textarea');
  await field.fill('   ');
  assert.ok(await add.locator('button').isDisabled());
  await field.fill('请检查交付日期');
  await page.setViewportSize({ width: 360, height: 410 });
  await page.evaluate(() => window.send({
    type: 'settings', settings: { language: 'zh-CN', dark: true, accent: '#65d4b9', muted: '#aeb9bb', fontScale: 1.4 },
  }));
  await frame.locator('html[data-office-theme=dark]').waitFor({ state: 'attached' });
  assert.equal(await field.inputValue(), '请检查交付日期');
  assert.notEqual(await field.evaluate(el => getComputedStyle(el).caretColor), 'rgba(0, 0, 0, 0)');
  await add.locator('button').tap();
  const item = sheet.locator('article');
  await item.locator('textarea').fill('请确认日期');
  await item.getByRole('button', { name: '保存' }).tap();
  await item.getByRole('button', { name: '解决', exact: true }).tap();
  await item.getByRole('button', { name: '标记为未解决' }).waitFor();
  assert.equal(await item.locator('textarea').inputValue(), '请确认日期');
  assert.equal(await sheet.evaluate(el => el.scrollWidth - el.clientWidth), 0);
  assert.equal(await action('comments').locator('.badge').textContent(), '1');
  await item.getByRole('button', { name: '删除' }).tap();
  await item.waitFor({ state: 'detached' });
  assert.ok(await action('comments').locator('.badge').isHidden());
});

test('notes switch exclusively with sheets and save rich and plain text through the host', async t => {
  const { page, frame, action, sheet, selected } = await compact(t);
  await action('insert').tap();
  await action('notes').tap();
  assert.deepEqual(await selected(), ['notes']);
  assert.ok(await sheet.isHidden());
  const toolbar = frame.locator('pptx-ui-notes-toolbar');
  const rich = frame.locator('.pptxv-notes-rich-editor');
  const toggle = toolbar.locator('[data-notes-control=toggleRich]');
  if (!await rich.isVisible()) await toggle.tap();
  await rich.fill('阶段总结');
  await page.keyboard.press('Control+a');
  for (const id of ['bold', 'italic', 'underline', 'strike', 'bullet', 'numbered']) {
    const button = toolbar.locator('[data-notes-control=' + id + ']');
    await button.tap();
    if (id === 'bold') await rich.locator('b, strong').first().waitFor();
    assert.equal(await button.getAttribute('aria-pressed'), 'true', id);
    assert.equal(await rich.evaluate(() => getSelection().toString()), '阶段总结', id);
  }
  await toolbar.locator('[data-notes-control=indent]').tap();
  await rich.locator('[data-indent-level="1"]').waitFor();
  await toolbar.locator('[data-notes-control=outdent]').tap();
  assert.ok(await rich.locator('[data-indent-level="1"]').isHidden());
  await toolbar.locator('[data-notes-control=numbered]').tap();
  await toolbar.locator('[data-notes-control=link]').tap();
  await toolbar.locator('input[name=url]').waitFor();
  assert.equal(await toolbar.locator('input[name=text]').inputValue(), '阶段总结');
  await toolbar.locator('.cancel').tap();
  assert.ok(await toolbar.locator('[data-notes-control=print]').isHidden());
  await toggle.tap();
  const plain = frame.locator('.pptxv-notes-textarea');
  assert.equal(await plain.inputValue(), '阶段总结');
  await plain.fill('阶段总结与后续安排');
  await action('slides').tap();
  assert.deepEqual(await selected(), ['slides']);
  assert.ok(await plain.isHidden());
  await page.evaluate(() => window.send({ type: 'snapshot', id: 42 }));
  await page.waitForFunction(() => window.events.some(e => e.id === 42));
  const bytes = await page.evaluate(() => Array.from(window.events.find(e => e.id === 42).content));
  const parts = unzipSync(Uint8Array.from(bytes));
  assert.match(strFromU8(parts['ppt/notesSlides/notesSlide1.xml']), /阶段总结与后续安排/);
});

test('notes and Forms links validate and save inside the sandbox without external requests', async t => {
  const { page, frame, action, sheet } = await compact(t);
  await action('notes').tap();
  const rich = frame.locator('.pptxv-notes-rich-editor');
  const toolbar = frame.locator('pptx-ui-notes-toolbar');
  if (!await rich.isVisible()) await toolbar.locator('[data-notes-control=toggleRich]').tap();
  await rich.fill('本周会议');
  await page.keyboard.press('Control+a');
  await toolbar.locator('[data-notes-control=link]').tap();
  const address = toolbar.locator('input[name=url]');
  await toolbar.locator('.insert').tap();
  assert.equal(await address.getAttribute('aria-invalid'), 'true');
  await address.fill('https://example.com/');
  await toolbar.locator('input[name=text]').fill('进度跟踪');
  await page.setViewportSize({ width: 320, height: 290 });
  await address.press('Enter');
  await rich.locator('a').waitFor();
  assert.equal(await rich.locator('a').textContent(), '进度跟踪');
  await page.setViewportSize({ width: 390, height: 742 });
  await action('insert').tap();
  await sheet.locator('[data-insert-control="insert.forms.forms"]').tap();
  const url = sheet.locator('form input[type=url]');
  const submit = sheet.locator('form button[type=submit]');
  await url.fill('https://example.com/');
  await submit.tap();
  assert.ok(await url.evaluate(el => el.validity.customError));
  await url.fill('https://forms.office.com/r/ABC123');
  await submit.tap();
  await sheet.waitFor({ state: 'hidden' });
  await page.evaluate(() => window.send({ type: 'snapshot', id: 47 }));
  await page.waitForFunction(() => window.events.some(e => e.id === 47));
  const bytes = await page.evaluate(() => Array.from(window.events.find(e => e.id === 47).content));
  const parts = unzipSync(Uint8Array.from(bytes));
  assert.match(strFromU8(parts['ppt/notesSlides/_rels/notesSlide1.xml.rels']), /example\.com/);
  assert.match(strFromU8(parts['ppt/slides/_rels/slide1.xml.rels']), /forms\.office\.com\/r\/ABC123/);
});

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

test('embedded video survives touch playback, saving, reopening and menu gestures', t => checkEmbeddedMedia(t, editor));
test('the preview turns once per vertical wheel gesture', t => checkPreviewWheel(t, preview));
test('the wheel scrolls a tall slide before turning at its edge', t => checkZoomedWheel(t, preview));
test('the wheel changes slides on the canvas and leaves inline edits alone', t => checkEditorWheel(t, editor));

test('renders an offline preview and changes slides on the private port', async t => {
  const { page, frame, errors } = await openFrame(t, { source: preview, preview: true });
  const policy = await frame.locator('meta[http-equiv=Content-Security-Policy]').getAttribute('content');
  assert.doesNotMatch(policy, /media-src/);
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
