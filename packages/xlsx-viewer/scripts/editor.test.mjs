import assert from 'node:assert/strict';
import test from 'node:test';
import { buildEditor } from './build.mjs';
import { fixture } from './browser-fixture.mjs';

const source = await buildEditor();

async function rowFixture(t) {
  const { browser, page, frame, errors } = await fixture({ source, desktop: true });
  t.after(() => browser.close());
  const book = frame.locator('xlsx-editor');
  const field = frame.locator('.xfb .xg-field-input');
  const row = frame.locator('.xg-hdr-row .xg-hd[data-index="0"]:visible').first();
  const expectHeight = async height => {
    await row.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal((await row.boundingBox()).height, height);
    assert.deepEqual(errors, []);
  };
  const edit = async (address, value) => {
    await book.evaluate((editor, address) => editor.select(address), address);
    await field.click();
    await field.press('Control+a');
    await page.keyboard.insertText(value);
    await field.press('Enter');
  };
  const button = name => frame.getByRole('button', { name, exact: true }).first();
  const format = async name => {
    await button('单元格').click();
    await button('格式').click();
    await frame.getByText(name, { exact: true }).first().click();
  };
  return { page, frame, book, field, row, edit, button, format, expectHeight };
}

test('fits the tallest cell, including hard breaks, blank lines and formula results, in one undo step', async t => {
  const { page, book, row, button, edit, expectHeight } = await rowFixture(t);
  const box = await row.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 1);
  await edit('A1', '甲\n\n乙');
  await expectHeight(60);
  await button('撤销').click();
  await expectHeight(20);
  assert.equal(await book.evaluate(b => b.workbook.sheets[0].rows.get(0)?.get(0)?.value), undefined);
  await button('重做').click();
  await expectHeight(60);
  await edit('B1', '="一"&CHAR(10)&"二"');
  await expectHeight(60);
  await edit('A1', '甲');
  await expectHeight(40);
  await edit('B1', '="一"&CHAR(10)&"二"&CHAR(10)&"三"');
  await expectHeight(60);
  await edit('B1', '乙');
  await expectHeight(20);
});

test('a long in-cell draft keeps its first and last lines visible before commit', async t => {
  const { page, frame, expectHeight } = await rowFixture(t);
  const outline = await frame.locator('.xg-outline:visible').first().boundingBox();
  await page.mouse.dblclick(outline.x + outline.width / 2, outline.y + outline.height / 2);
  const input = frame.locator('.xg-editor-host.xg-editing .xg-field-input');
  await input.waitFor();
  const lines = Array.from({ length: 12 }, (_, index) => (index + 1) + '月');
  await page.keyboard.insertText(lines.join('\n'));
  await expectHeight(20);
  assert.equal(await input.evaluate(node => node.scrollTop === 0 && node.scrollHeight <= node.clientHeight), true);
  await page.keyboard.press('Enter');
  await expectHeight(240);
});

test('in-cell line breaks resize again after AutoFit releases an identical fixed height', async t => {
  const { page, frame, book, row, format, edit, expectHeight } = await rowFixture(t);
  const outline = await frame.locator('.xg-outline:visible').first().boundingBox();
  await page.mouse.dblclick(outline.x + outline.width / 2, outline.y + outline.height / 2);
  await frame.locator('.xg-editor-host.xg-editing .xg-field-input').waitFor();
  await page.keyboard.insertText('上午');
  await page.keyboard.press('Alt+Enter');
  await page.keyboard.insertText('下午');
  await page.keyboard.press('Enter');
  await expectHeight(40);
  await book.evaluate(b => b.select('A1'));
  await format('行高...');
  const dialog = frame.locator('[data-dialog="row-height"]');
  await dialog.locator('input').fill('30');
  await dialog.locator('.xve-btn-primary').click();
  await expectHeight(40);
  assert.equal(await book.evaluate(b => b.workbook.sheets[0].rowInfo.get(0).customHeight), true);
  const { x, y, width, height } = await row.boundingBox();
  await page.mouse.move(x + width / 2, y + height - 2);
  assert.equal(await row.evaluate(node => getComputedStyle(node).cursor), 'row-resize');
  await page.mouse.dblclick(x + width / 2, y + height - 2);
  await edit('A1', '上午\n下午\n晚上');
  await expectHeight(60);
});

test('honors a fixed height and uses the measured wrapped width when AutoFit releases it', async t => {
  const { frame, book, row, button, format, edit, expectHeight } = await rowFixture(t);
  await edit('A1', '第一段内容\n第二段内容');
  await expectHeight(40);
  await book.evaluate(b => b.select('A1'));
  await button('自动换行').click();
  await expectHeight(80);
  await format('行高...');
  const dialog = frame.locator('[data-dialog="row-height"]');
  await dialog.locator('input').fill('24');
  await dialog.locator('.xve-btn-primary').click();
  await expectHeight(32);
  await edit('A1', '第一段内容\n第二段内容\n第三段内容');
  await expectHeight(32);
  await book.evaluate(b => b.select('A1'));
  await format('自动调整行高');
  await expectHeight(120);
  const text = frame.locator('.xg-tx:visible').first();
  assert.ok((await text.boundingBox()).height <= (await row.boundingBox()).height);
  await edit('A1', '完成');
  await expectHeight(20);
});

test('the row height dialog and AutoFit read the pending draft before measuring', async t => {
  const { frame, field, format, book, page, expectHeight } = await rowFixture(t);
  await field.fill('成都\n杭州');
  await format('行高...');
  const dialog = frame.locator('[data-dialog="row-height"]');
  assert.equal(await dialog.locator('input').inputValue(), '30');
  await dialog.locator('input').fill('72');
  await dialog.locator('.xve-btn-primary').click();
  await expectHeight(96);
  await field.click();
  await field.press('Control+End');
  await field.press('Alt+Enter');
  await page.keyboard.insertText('重庆');
  assert.equal(await field.inputValue(), '成都\n杭州\n重庆');
  await format('自动调整行高');
  await expectHeight(60);
  assert.equal(await book.evaluate(b => b.workbook.sheets[0].rows.get(0).get(0).value), '成都\n杭州\n重庆');
  assert.equal(await frame.locator('.xfb-editing').count(), 0);
});

test('resizing while editing commits the draft and does not select or resize the next rows', async t => {
  const { page, field, row, book, button, expectHeight } = await rowFixture(t);
  await field.fill('甲\n乙');
  const { x, y, width, height } = await row.boundingBox();
  await page.mouse.move(x + width / 2, y + height - 1);
  await page.mouse.down();
  await page.mouse.move(x + width / 2, y + height + 59, { steps: 5 });
  await page.mouse.up();
  await expectHeight(80);
  assert.equal(await book.evaluate(b => b.workbook.sheets[0].rows.get(0).get(0).value), '甲\n乙');
  assert.equal(await book.evaluate(b => b.workbook.sheets[0].rowInfo.size), 1);
  await button('撤销').click();
  await expectHeight(40);
  await button('撤销').click();
  await expectHeight(20);
});

test('pasted rows fit independently after resizing a selection at 110% zoom', async t => {
  const { page, frame, row, button, expectHeight } = await rowFixture(t);
  const second = frame.locator('.xg-hdr-row .xg-hd[data-index="1"]:visible').first();
  await frame.locator('.xg-sink-input').evaluate(node => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', '"甲\r\n乙"\t"一\n二\n三"\r\n"上午\n下午"\t12');
    node.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await expectHeight(60);
  assert.equal((await second.boundingBox()).height, 40);
  const first = await row.boundingBox();
  const x = first.x + first.width / 2;
  await page.mouse.move(x, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, first.y + first.height + 10, { steps: 5 });
  await page.mouse.up();
  await button('放大').click();
  await expectHeight(66);
  const edge = async () => (await second.boundingBox()).y - 1;
  const y = await edge();
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 22, { steps: 5 });
  await page.mouse.up();
  await expectHeight(88);
  assert.equal((await second.boundingBox()).height, 88);
  await page.mouse.dblclick(x, await edge());
  await expectHeight(66);
  assert.equal((await second.boundingBox()).height, 44);
});

test('opening an older file fits missing heights without dirtying it or overriding hidden and fixed rows', async t => {
  const { book, page, expectHeight } = await rowFixture(t);
  await book.evaluate(editor => {
    const sheet = editor.workbook.sheets[0];
    for (const row of [0, 1, 2]) sheet.rows.set(row, new Map([[0, { value: '甲\n乙\n丙' }]]));
    sheet.rowInfo.set(1, { height: 24, customHeight: true });
    sheet.rowInfo.set(2, { hidden: true });
    editor.dispatchEvent(new CustomEvent('workbook-change', { detail: { workbook: editor.workbook } }));
  });
  await page.evaluate(() => window.send({ type: 'flush', request: 1, key: '1' }));
  await page.waitForFunction(() => window.messages.some(m => m.type === 'snapshot' && m.request === 1));
  await page.evaluate(() => {
    const { bytes } = window.messages.find(m => m.type === 'snapshot' && m.request === 1);
    window.send({ type: 'close' });
    window.send({ type: 'open', key: '2', name: 'Earlier.xlsx', bytes });
  });
  await page.waitForFunction(() => window.messages.some(m => m.type === 'opened' && m.key === '2'));
  await expectHeight(60);
  const info = await book.evaluate(b => [0, 1, 2].map(row => b.workbook.sheets[0].rowInfo.get(row)));
  assert.ok(!info[0].customHeight);
  assert.equal(info[1].height, 24);
  assert.equal(info[1].customHeight, true);
  assert.equal(info[2].hidden, true);
  assert.equal(info[2].height, undefined);
  assert.equal(await page.evaluate(() => window.messages.some(m => m.type === 'dirty' && m.key === '2')), false);
});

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
