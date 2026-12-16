import { expect, type Page } from '@playwright/test';
import { randomUUID } from 'node:crypto';
import { type ReplicaEntry, type ReplicaChange } from '../../../shared/replicas/model';
import { cloudStorage, preferences, startDesktop, startWeb } from './mind-map-support';
import type { AttachmentBroker } from './lounge-attachments-support';

export type Mode = 'local' | 'remote' | 'web' | 'phone';
export class Directory {
  readonly entries = new Map<string, ReplicaEntry>();
  readonly puts: ReplicaChange[] = [];
  list() { return { entries: [...this.entries.values()] }; }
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

export interface Options { mode: Mode; cloud: Directory; dark?: boolean; size?: number; peers?: AttachmentBroker }
export async function startLibrary(kind: 'boards' | 'notes', page: Page, options: Options) {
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
      return route.fulfill({ json: cloud.put(request.url().split('/').pop()!, request.postDataJSON()) });
    });
  } else {
    storage[kind === 'boards' ? 'boardDirectory' : 'noteDirectory'] = raw => {
      if (storage.offline) throw new Error('offline');
      const input = raw as { operation: string; id: string; change: ReplicaChange };
      if (input.operation === 'list') return cloud.list();
      expect(Object.keys(input).sort()).toEqual(['change', 'id', 'operation']);
      return cloud.put(input.id, input.change);
    };
    await startDesktop(page, storage, () => ({}), !!peers);
  }
  return storage;
}
