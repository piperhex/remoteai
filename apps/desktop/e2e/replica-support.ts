import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { type ReplicaEntry, type ReplicaChange } from '../../../shared/replicas/model';
import type { BoardRecord } from '../../../shared/boards/library';
import type { NoteRecord } from '../../../shared/notes/model';
import type { LibraryTree } from '../../../shared/library/tree';
import { cloudStorage, preferences, startDesktop, startWeb } from './mind-map-support';
import type { AttachmentBroker } from './lounge-attachments-support';

export type Mode = 'local' | 'remote' | 'web' | 'phone';
export class Directory {
  readonly entries = new Map<string, ReplicaEntry>();
  readonly puts: ReplicaChange[] = [];
  tree?: LibraryTree;
  list() { return { entries: [...this.entries.values()], ...(this.tree ? { tree: this.tree } : {}) }; }
  putTree(input: unknown) {
    if (!this.tree) throw new Error('Unexpected tree write to a legacy directory');
    const tree = input as LibraryTree;
    expect(Object.keys(tree).sort()).toEqual(['folders', 'placements', 'revision']);
    for (const folder of tree.folders) expect(Object.keys(folder).sort()).toEqual(['id', 'parentId', 'title']);
    for (const note of tree.placements) expect(Object.keys(note).sort()).toEqual(['id', 'parentId']);
    if (tree.revision !== this.tree.revision) return { conflict: true, tree: this.tree };
    this.tree = { ...tree, revision: tree.revision + 1 };
    return { conflict: false, tree: this.tree };
  }
  put(id: string, change: ReplicaChange) {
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
  seed(count: number, label = '阅读记录 ') {
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      this.entries.set(id, { id, title: label + (i + 1), modified: Date.now() - (i + 1) * 86400000,
        deleted: false, versionKey: 'a'.repeat(64), revision: 1 });
    }
  }
}

type LocalRecords = { boards: BoardRecord; notes: NoteRecord };
export function replicaRecords<K extends keyof LocalRecords>(page: Page, kind: K) {
  return page.evaluate(name => new Promise<LocalRecords[K][]>((resolve, reject) => {
    const open = indexedDB.open('remoteai-' + name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const query = db.transaction('replicas').objectStore('replicas').getAll();
      query.onerror = () => reject(query.error);
      query.onsuccess = () => { db.close(); resolve(query.result); };
    };
  }), kind);
}

export interface Options {
  mode: Mode; cloud: Directory; dark?: boolean; size?: number; peers?: AttachmentBroker;
  accountHost?: ReturnType<typeof cloudStorage>['accountHost'];
}
export async function startLibrary(kind: 'boards' | 'notes' | 'workbooks', page: Page, options: Options) {
  const { mode, cloud, dark = false, size = 14, peers } = options;
  const storage = cloudStorage();
  await preferences(page, size, dark);
  if (peers) await peers.install(page.context());
  if (mode === 'web' || mode === 'phone') {
    await startWeb(page, storage, !!peers);
    await page.route('https://map.test/api/v1/' + kind + '**', async route => {
      if (storage.offline) return route.abort();
      const request = route.request();
      if (request.method() === 'GET') return route.fulfill({ json: cloud.list() });
      expect(request.method()).toBe('PUT');
      if (request.url().endsWith('/tree')) {
        return route.fulfill({ json: cloud.putTree(request.postDataJSON()) });
      }
      return route.fulfill({ json: cloud.put(request.url().split('/').pop()!, request.postDataJSON()) });
    });
  } else {
    const field = { boards: 'boardDirectory', notes: 'noteDirectory', workbooks: 'workbookDirectory' } as const;
    storage[field[kind]] = raw => {
      if (storage.offline) throw new Error('offline');
      const input = raw as { operation: string; id: string; change: ReplicaChange; tree?: unknown };
      if (input.operation === 'list') return cloud.list();
      if (input.operation === 'putTree') {
        expect(Object.keys(input).sort()).toEqual(['operation', 'tree']);
        return cloud.putTree(input.tree);
      }
      expect(Object.keys(input).sort()).toEqual(['change', 'id', 'operation']);
      return cloud.put(input.id, input.change);
    };
    storage.accountHost = options.accountHost;
    await startDesktop(page, storage, () => ({}), !!peers);
  }
  return storage;
}
