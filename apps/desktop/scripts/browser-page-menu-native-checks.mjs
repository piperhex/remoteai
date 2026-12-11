import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect as baseExpect } from '@playwright/test';
import { probe } from './browser-context-menu-checks.mjs';

const expect = baseExpect.configure({ timeout: 20_000 });
const probePath = fileURLToPath(new URL('./browser-context-menu-probe.ps1', import.meta.url));
export const select = (pid, index) => execFileSync('powershell', ['-NoProfile', '-File', probePath,
  '-ProcessId', String(pid), '-Action', 'select', '-Index', String(index)], { windowsHide: true, stdio: 'pipe' });

export async function holdSelection({ child, selection, pid }) {
  const box = await selection.boundingBox();
  const session = await child.context().newCDPSession(child);
  await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart',
    touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] });
  try { await readMenu(pid); }
  finally {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: false });
    await session.detach();
  }
}

export async function closeFocusedTab({ page, pid }) {
  const { x, y } = await page.locator('.browser-tab-selected [data-page-capture]').evaluate(element => {
    const box = element.getBoundingClientRect();
    return { x: Math.round((box.left + box.width / 2) * devicePixelRatio),
      y: Math.round((box.top + box.height / 2) * devicePixelRatio) };
  });
  execFileSync('powershell', ['-NoProfile', '-File', probePath, '-ProcessId', String(pid),
    '-Action', 'close-tab', '-X', String(x), '-Y', String(y)], { windowsHide: true, stdio: 'pipe' });
}

export async function readMenu(pid) {
  let menu;
  await expect.poll(() => { try { menu = probe(pid); return true; } catch { return false; } }).toBe(true);
  return menu;
}

async function open(child, selector, pid) {
  await child.locator(selector).click({ button: 'right' });
  return readMenu(pid);
}

export async function verifyPreservedMenus({ page, child, pid }) {
  const id = (await page.locator('.browser-tab-selected').getAttribute('id')).replace('page-', '');
  const binding = await page.evaluate(label => window.__TAURI_INTERNALS__.invoke('annotation_menu_fixture', { label }),
    `provider-browser-${id}`);
  const registration = { id, kind: 'provider', token: binding.token, binding };
  expect(registration?.binding.enabled).toBe(true);
  for (const selector of ['#page-target', '#copy-target', '#link-target', '#image-target', '#input-target', 'iframe']) {
    await child.evaluate(selector => {
      const target = document.querySelector(selector);
      getSelection()?.removeAllRanges();
      if (selector === '#copy-target') {
        const range = document.createRange(); range.selectNodeContents(target); getSelection()?.addRange(range);
      }
      if (target instanceof HTMLInputElement) target.select();
    }, selector);
    await page.evaluate(request => window.__TAURI_INTERNALS__.invoke('browser_annotation_menu',
      { request: { ...request, binding: null } }), registration);
    const before = await open(child, selector, pid); probe(pid, 'dismiss');
    await page.evaluate(request => window.__TAURI_INTERNALS__.invoke('browser_annotation_menu', { request }), registration);
    const after = await open(child, selector, pid);
    const prefix = ['引用网页', '截图并标注', ''];
    if (after.items[0] === '引用选中文本') prefix.unshift('引用选中文本');
    expect(after.items.slice(0, prefix.length)).toEqual(prefix);
    const items = after.items.slice(prefix.length), states = after.states.slice(prefix.length);
    if (prefix[0] === '引用选中文本') {
      const highlight = before.items.findIndex(item => /复制指向|Copy link to highlight/i.test(item));
      const copy = before.items.findIndex(item => /^(复制|Copy)\b|^复制[（(&\t]/i.test(item));
      const index = items.findIndex(item => /^用.*搜索“/.test(item));
      expect(index, items.join(' | ')).toBe((highlight >= 0 ? highlight : copy) + 1);
      items.splice(index, 1); states.splice(index, 1);
    }
    expect(items).toEqual(before.items);
    expect(states).toEqual(before.states);
    probe(pid, 'dismiss');
  }
  // Original navigation and reload commands still execute through WebView2's own command IDs.
  await child.locator('#link-target').click();
  await expect(child).toHaveURL(/second/);
  let menu = await open(child, '#page-target', pid);
  select(pid, menu.items.findIndex(item => /返回|Back/.test(item)));
  await expect(child).not.toHaveURL(/second/);
  menu = await open(child, '#page-target', pid);
  select(pid, menu.items.findIndex(item => /前进|Forward/.test(item)));
  await expect(child).toHaveURL(/second/);
  const started = await child.evaluate(() => performance.timeOrigin);
  menu = await open(child, '#page-target', pid);
  select(pid, menu.items.findIndex(item => /刷新|Refresh|Reload/.test(item)));
  await expect.poll(() => child.evaluate(() => performance.timeOrigin).catch(() => started)).not.toBe(started);
  // Inspect must still open the real native inspector, also when the target is inside an iframe.
  await child.frameLocator('iframe').locator('#frame-target').click({ button: 'right' });
  menu = await readMenu(pid);
  select(pid, menu.items.findIndex(item => /检查|Inspect/.test(item)));
  await expect(page.locator('.browser-inspector-panel')).toBeVisible();
  await page.locator('.browser-inspector-toolbar button').last().click();
  await expect(page.locator('.browser-inspector-panel')).toBeHidden();
}

export async function verifyNativeAnnotation({ page, child, pid, output, label, touch = false }) {
  probe(pid, 'prepare');
  const references = Number(await page.getByTestId('references').textContent());
  const original = await child.evaluate(() => performance.timeOrigin);
  if (touch) {
    const geometry = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('context_menu_fixture',
      { scale: 1.25, zoom: 1, id: document.querySelector('.browser-tab-selected').id.slice(5) }));
    await expect.poll(() => child.evaluate(() => devicePixelRatio)).toBeCloseTo(geometry.scale, 1);
    const box = await child.locator('#page-target').boundingBox();
    const session = await child.context().newCDPSession(child);
    await session.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart',
      touchPoints: [{ x: box.x + 50, y: box.y + 20 }] });
    try { await readMenu(pid); }
    finally { await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); }
    await session.detach();
  } else await child.locator('#page-target').click({ button: 'right' });
  const menu = await readMenu(pid);
  expect(menu.items.slice(0, 3)).toEqual(['引用网页', '截图并标注', '']);
  probe(pid, 'read', `${output}/${label}-menu.png`);
  select(pid, 1);
  const editor = page.frameLocator('iframe[title="图片标注"]');
  await expect(editor.getByRole('button', { name: '完成', exact: true })).toBeEnabled();
  const canvas = editor.locator('canvas');
  const before = await canvas.evaluate(node => node.toDataURL());
  const box = await canvas.boundingBox();
  await page.mouse.move(box.x + box.width * .2, box.y + box.height * .25); await page.mouse.down();
  await page.mouse.move(box.x + box.width * .7, box.y + box.height * .45, { steps: 10 }); await page.mouse.up();
  expect(await canvas.evaluate(node => node.toDataURL())).not.toBe(before);
  await page.screenshot({ path: `${output}/${label}-editor.png` });
  await editor.getByRole('button', { name: '完成', exact: true }).click();
  await expect(page.locator('[aria-label="图片附件"] img')).toHaveCount(1);
  await expect(page.getByRole('textbox', { name: '消息', exact: true })).toHaveValue('请查看标注的位置');
  await expect(page.getByTestId('references')).toHaveText(String(references + 1));
  expect(await child.evaluate(() => performance.timeOrigin)).toBe(original);
  await page.screenshot({ path: `${output}/${label}-draft.png` });
  await child.locator('#input-target').fill('manual input');
  await open(child, '#page-target', pid); select(pid, 0);
  const quoted = page.getByTestId('page-quote');
  await expect(quoted).toContainText('18336');
  await expect(quoted).toHaveAttribute('data-tab-id', /.+/);
  const tabId = await quoted.getAttribute('data-tab-id');
  const threadId = 'page-menu-' + new URL(page.url()).searchParams.get('mode');
  const use = command => page.evaluate(request => window.__TAURI_INTERNALS__.invoke('codex_gui_browser', { request }),
    { threadId, tabId, command });
  const snapshot = await use({ action: 'snapshot' });
  const field = snapshot.result.elements.find(element => element.value === 'manual input');
  expect(field).toBeDefined();
  await use({ action: 'type', reference: field.reference, text: 'updated through quote' });
  await expect(child.locator('#input-target')).toHaveValue('updated through quote');
  expect(await child.evaluate(() => performance.timeOrigin)).toBe(original);
  await page.screenshot({ path: `${output}/${label}-reference.png` });
  await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
  const disabled = await open(child, '#page-target', pid);
  expect(disabled.items[0]).toBe('引用网页');
  expect(disabled.states[0] & 3).not.toBe(0);
  probe(pid, 'read', `${output}/${label}-disabled.png`); probe(pid, 'dismiss');
  await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
  await open(child, '#page-target', pid);
  await page.getByRole('button', { name: '切换草稿', exact: true }).evaluate(button => button.click());
  await expect(page.getByTestId('scope')).toHaveText('draft-b');
  select(pid, 1);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
  await expect(page.locator('[aria-label="图片附件"] img')).toHaveCount(0);
}
