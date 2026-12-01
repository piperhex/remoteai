import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expect as baseExpect } from '@playwright/test';
import { probe } from './browser-context-menu-checks.mjs';

const expect = baseExpect.configure({ timeout: 20_000 });
const probePath = fileURLToPath(new URL('./browser-context-menu-probe.ps1', import.meta.url));
export const select = (pid, index) => execFileSync('powershell', ['-NoProfile', '-File', probePath,
  '-ProcessId', String(pid), '-Action', 'select', '-Index', String(index)], { windowsHide: true, stdio: 'pipe' });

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
    expect(after.items.slice(0, 2)).toEqual(['标注并引用', '']);
    expect(after.items.slice(2)).toEqual(before.items);
    expect(after.states.slice(2)).toEqual(before.states);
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
  const original = await child.evaluate(() => performance.timeOrigin);
  if (touch) {
    const geometry = await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('context_menu_fixture',
      { scale: 1.25, zoom: 1 }));
    const box = await child.locator('#page-target').boundingBox();
    execFileSync('powershell', ['-NoProfile', '-File', probePath, '-ProcessId', String(pid),
      '-Action', 'long-press', '-X', String(Math.round(geometry.x + (box.x + 50) * geometry.scale)),
      '-Y', String(Math.round(geometry.y + (box.y + 20) * geometry.scale))], { windowsHide: true, stdio: 'pipe' });
  } else await child.locator('#page-target').click({ button: 'right' });
  const menu = await readMenu(pid);
  expect(menu.items.slice(0, 2)).toEqual(['标注并引用', '']);
  probe(pid, 'read', `${output}/${label}-menu.png`);
  select(pid, 0);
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
  await expect(page.getByTestId('references')).toHaveText('1');
  expect(await child.evaluate(() => performance.timeOrigin)).toBe(original);
  await page.screenshot({ path: `${output}/${label}-draft.png` });
  await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
  const disabled = await open(child, '#page-target', pid);
  expect(disabled.items[0]).toBe('标注并引用');
  expect(disabled.states[0] & 3).not.toBe(0);
  probe(pid, 'read', `${output}/${label}-disabled.png`); probe(pid, 'dismiss');
  await page.getByRole('button', { name: '切换引用可用状态', exact: true }).click();
  await open(child, '#page-target', pid);
  await page.getByRole('button', { name: '切换草稿', exact: true }).evaluate(button => button.click());
  await expect(page.getByTestId('scope')).toHaveText('draft-b');
  select(pid, 0);
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(page.locator('iframe[title="图片标注"]')).toHaveCount(0);
  await expect(page.locator('[aria-label="图片附件"] img')).toHaveCount(0);
}
