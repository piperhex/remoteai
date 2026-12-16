import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { type NoteEntry, type NoteChange } from '../../../shared/notes/model';
import { cloudStorage, enterDiscovery, preferences, startDesktop, startWeb } from './mind-map-support';
import type { AttachmentBroker } from './lounge-attachments-support';

export type Mode = 'local' | 'remote' | 'web' | 'phone';
export const entry = (page: Page) => page.getByRole('button', { name: '笔记', exact: true });
export const frame = (page: Page) => page.frameLocator('.notes-editor');
export const body = (page: Page) => frame(page).locator('.vditor-ir [contenteditable=true]').first();
export const rows = (page: Page) => page.locator('.notes-row');
export const title = (page: Page) => page.locator('.notes-name');
export const sync = (page: Page) => page.getByRole('button', { name: '同步笔记' }).last().click();
export const back = (page: Page) => page.getByRole('button', { name: '返回笔记列表' }).click();
export const marker = '旅行手记';
export const name = '周末出行计划';
export const plan = '明早九点从南门出发，带上相机和雨伞。';

export async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.screenshot({ path: '../../.codex-tmp/notes/screenshots/' + name + '.png', animations: 'disabled' });
}

export async function expectNoteInsets(page: Page) {
  const workspace = await page.locator('.notes-workspace').boundingBox();
  const editor = await page.locator('.notes-editor').boundingBox();
  expect(editor!.x).toBeCloseTo(workspace!.x, 0);
  expect(editor!.width).toBeCloseTo(workspace!.width, 0);
  const content = frame(page).locator('.vditor-reset:visible, .vditor-sv:visible');
  const fields = [title(page), ...await content.all()];
  expect(fields.length).toBeGreaterThan(1);
  for (const field of fields) {
    const padding = await field.evaluate(el => {
      const style = getComputedStyle(el);
      const panel = el.parentElement!;
      const parentLeft = panel.getBoundingClientRect().left + panel.clientLeft;
      const box = el.getBoundingClientRect();
      const split = el.matches('.vditor-sv') ? panel.querySelector('.note-splitter') : null;
      const divider = split?.getClientRects()[0];
      // Split panes can be fractional pixels wide, while clientWidth rounds to a whole pixel.
      const rightInset = panel.offsetWidth - panel.clientWidth - panel.clientLeft;
      const parentRight = panel.getBoundingClientRect().right - rightInset;
      const right = divider && divider.left > box.left ? divider.left : parentRight;
      const left = box.left - parentLeft + parseFloat(style.paddingLeft);
      return [left, right - box.right + parseFloat(style.paddingRight)];
    });
    expect(padding[0]).toBeCloseTo(16, 0);
    expect(padding[1]).toBeCloseTo(16, 0);
  }
}

export async function switchMode(page: Page, next: 'ir' | 'wysiwyg' | 'sv', touch = false) {
  const editor = frame(page);
  // Wait until Vditor has finished rebuilding selection and toolbar state after a mode change.
  await expect(editor.locator('.vditor-hint:visible')).toHaveCount(0);
  for (const selector of ['[data-type=edit-mode]', '[data-mode=' + next + ']']) {
    const target = editor.locator(selector);
    if (touch) await target.tap({ timeout: 5000 });
    else await target.click({ timeout: 5000 });
  }
  await expect(editor.locator('.vditor-' + next).first()).toBeVisible();
}

export async function pasteMarkdown(page: Page, text: string) {
  await body(page).click();
  await page.keyboard.press('Control+a');
  await body(page).evaluate((el, md) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', md);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  }, text);
}

export class Directory {
  readonly entries = new Map<string, NoteEntry>();
  readonly puts: NoteChange[] = [];
  list() { return { entries: [...this.entries.values()] }; }
  put(id: string, change: NoteChange) {
    expect(Object.keys(change).sort()).toEqual(['deleted', 'revision', 'title', 'versionKey']);
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(change.versionKey).toMatch(change.deleted ? /^$/ : /^[0-9a-f]{64}$/);
    this.puts.push(change);
    const existing = this.entries.get(id);
    if (existing && existing.revision !== change.revision) return { conflict: true, entry: existing };
    const entry = { ...change, id, modified: Date.now(), revision: change.revision + 1 };
    this.entries.set(id, entry);
    return { conflict: false, entry };
  }
  seed(count: number) {
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      this.entries.set(id, { id, title: '阅读记录 ' + (i + 1), modified: Date.now() - (i + 1) * 86400000,
        deleted: false, versionKey: 'a'.repeat(64), revision: 1 });
    }
  }
}

interface Options { mode: Mode; cloud: Directory; dark?: boolean; size?: number; peers?: AttachmentBroker }
export async function startNotes(page: Page, { mode, cloud, dark = false, size = 14, peers }: Options) {
  const storage = cloudStorage();
  await preferences(page, size, dark);
  if (peers) await peers.install(page.context());
  if (mode === 'web' || mode === 'phone') {
    await startWeb(page, storage, !!peers);
    await page.route('https://map.test/api/v1/notes**', async route => {
      if (storage.offline) return route.abort();
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: cloud.list() });
      expect(request.method()).toBe('PUT');
      return route.fulfill({ json: cloud.put(request.url().split('/').pop()!, request.postDataJSON()) });
    });
  } else {
    storage.noteDirectory = raw => {
      if (storage.offline) throw new Error('offline');
      const input = raw as { operation: string; id: string; change: NoteChange };
      if (input.operation === 'list') return cloud.list();
      expect(Object.keys(input).sort()).toEqual(['change', 'id', 'operation']);
      return cloud.put(input.id, input.change);
    };
    await startDesktop(page, storage, () => ({}), !!peers);
  }
  return storage;
}

export async function visit(page: Page, mode: Mode, screenshot?: string) {
  await enterDiscovery(page, mode);
  await entry(page).scrollIntoViewIfNeeded();
  if (screenshot) await capture(page, screenshot);
  await entry(page).click();
  await expect(page.locator('.notes-add:enabled, .notes-mobile .notes-name')).toBeVisible({ timeout: 15000 });
}

export async function create(page: Page, noteTitle = name, text = marker) {
  await page.locator('.notes-add').click();
  await title(page).fill(noteTitle);
  await expect(body(page)).toBeVisible({ timeout: 15_000 });
  await body(page).click();
  await page.keyboard.insertText(text);
  await expect(body(page)).toContainText(text);
  await page.keyboard.press('Control+s');
  await expect(page.locator('.notes-status')).toContainText('本机副本', { timeout: 10_000 });
}
