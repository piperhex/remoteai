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

export async function capture(page: Page, name: string) {
  await expect(page.locator('.adm-toast-mask')).toHaveCount(0);
  await page.screenshot({ path: '../../.codex-tmp/notes/screenshots/' + name + '.png', animations: 'disabled' });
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
  await expect(page.locator('.notes-add')).toBeEnabled({ timeout: 15000 });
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
