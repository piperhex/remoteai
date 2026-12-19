import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEditor } from './build.mjs';
import { fixture } from './browser-fixture.mjs';

const source = await buildEditor();
test('commits and reopens a formula in WebViews without the Popover API', async t => {
  const { browser, page, frame, errors } = await fixture({
    source, desktop: true,
    initScript: () => {
      delete HTMLElement.prototype.showPopover;
      delete HTMLElement.prototype.hidePopover;
      const matches = Element.prototype.matches;
      Element.prototype.matches = function (selector) {
        if (selector === ':popover-open') throw new DOMException('Unsupported selector', 'SyntaxError');
        return matches.call(this, selector);
      };
    },
  });
  t.after(() => browser.close());
  const formula = frame.locator('.xfb .xg-field-input');
  await formula.fill('=SU');
  await frame.locator('.xg-assist-option[data-name=SUM]').waitFor({ timeout: 4000 });
  await formula.fill('=SUM(13,29)');
  await formula.press('Enter');
  assert.deepEqual(errors, []);
  await page.waitForFunction(() => window.messages.some(m => m.type === 'snapshot' && m.revision > 1),
    null, { timeout: 5000 });
  await page.evaluate(() => {
    const { bytes } = window.messages.findLast(m => m.type === 'snapshot');
    window.send({ type: 'close' });
    window.send({ type: 'open', key: '2', name: 'Reopened.xlsx', bytes });
  });
  await page.waitForFunction(() => window.messages.some(m => m.type === 'opened' && m.key === '2'),
    null, { timeout: 5000 });
  const value = await frame.locator('xlsx-editor').evaluate(editor => {
    editor.select('A1');
    return editor.workbook.sheets[0].rows.get(0).get(0).value;
  });
  assert.equal(value, 42);
  assert.equal(await formula.inputValue(), '=SUM(13,29)');
  assert.deepEqual(errors, []);
});

test('loads the local script under the desktop CSP and switches languages without resetting cells', async t => {
  const { browser, page, frame, errors, language } = await fixture({ source, desktop: true });
  t.after(() => browser.close());
  const formula = frame.locator('.xfb .xg-field-input');
  await formula.fill('=SUM(6,7)');
  await formula.press('Enter');
  await frame.locator('xlsx-editor').evaluate(editor => editor.select('A1'));
  await page.context().setOffline(true);
  const names = new Set();
  for (const code of ['en', 'ru', 'ja', 'zh']) {
    await language(code);
    await frame.locator('html[lang^="' + code + '"]').waitFor({ timeout: 5000 });
    names.add(await frame.locator('.title .more').getAttribute('aria-label'));
    const home = await frame.locator('.xve-ribbon [role=tab]').first().textContent();
    assert.equal(home.trim(), code === 'zh' ? '开始' : 'Home');
    assert.equal(await frame.locator('.xst-add').getAttribute('title'), code === 'zh' ? '新建工作表' : 'New sheet');
    assert.equal(await frame.locator('.xfb-fx').getAttribute('aria-label'),
      code === 'zh' ? '插入函数' : 'Insert Function');
    assert.equal(await formula.inputValue(), '=SUM(6,7)');
  }
  assert.equal(names.size, 4);
  assert.deepEqual(errors, []);
});

test('the file list toggle keeps an uncommitted formula and restores Back in single-pane mode', async t => {
  const { browser, page, frame, errors } = await fixture({ source, desktop: true });
  t.after(() => browser.close());
  const button = frame.locator('.title button').first();
  const back = await button.getAttribute('aria-label');
  const change = sidebar => page.evaluate(sidebar => window.send({ type: 'fileSidebar', sidebar }), sidebar);
  await change({ expanded: true, label: 'Collapse file list' });
  await frame.locator('.title button[aria-expanded=true]:first-child').waitFor({ timeout: 2000 });
  const formula = frame.locator('.xfb .xg-field-input');
  await formula.fill('=SUM(6,');
  await button.click();
  await page.waitForFunction(() => window.messages.some(event => event.type === 'toggleFileSidebar'));
  await change({ expanded: false, label: 'Expand file list' });
  await frame.locator('.title button[aria-label="Expand file list"]').waitFor({ timeout: 2000 });
  assert.equal(await button.getAttribute('aria-expanded'), 'false');
  assert.equal(await formula.inputValue(), '=SUM(6,');
  assert.equal(await formula.evaluate(input => input.matches(':focus')), true);
  assert.equal(await page.evaluate(() => window.messages.some(event => event.action === 'back')), false);
  await change(undefined);
  await frame.getByRole('button', { name: back, exact: true }).waitFor({ timeout: 2000 });
  assert.equal(await button.getAttribute('aria-expanded'), null);
  assert.deepEqual(errors, []);
});

for (const [width, height] of [[1550, 780], [850, 650], [390, 780]]) {
  test(`offline editor at ${width}px`, async t => {
    const { browser, page, frame, errors } = await fixture({ width, height, phone: width < 500, source });
    t.after(() => browser.close());
    const book = frame.locator('xlsx-editor');
    const formula = frame.locator('.xfb .xg-field-input');
    const screenshot = async state => {
      if (process.env.XLSX_SCREENSHOTS) {
        await page.screenshot({ path: `${process.env.XLSX_SCREENSHOTS}/package-${width}-${state}.png` });
      }
    };
    await screenshot('blank');
    await formula.fill('=SU');
    await frame.locator('.xg-assist-option[data-name=SUM]').waitFor({ timeout: 4000 });
    await screenshot('suggest');
    const draft = () => page.evaluate(() => window.messages.findLast(event => event.type === 'draft')?.editing);
    assert.equal(await draft(), true);
    await frame.locator('.xfb-cancel').click();
    await page.waitForFunction(() => window.messages.findLast(event => event.type === 'draft')?.editing === false);
    assert.equal(await formula.inputValue(), '');
    if (width > 900) {
      const mode = frame.locator('.xve-ribbon-actions .mode-select');
      assert.deepEqual(await mode.evaluate(control => {
        const style = getComputedStyle(control);
        return [style.color, style.backgroundColor];
      }), ['rgb(255, 255, 255)', 'rgb(33, 115, 70)']);
    }
    await formula.fill('=SUM(2,3)');
    await formula.press('Enter');
    await book.evaluate(editor => editor.select('A1'));
    assert.equal(await formula.inputValue(), '=SUM(2,3)');
    await screenshot('calculated');
    assert.deepEqual(errors, []);
  });
}
