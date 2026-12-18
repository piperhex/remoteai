import { randomUUID } from 'node:crypto';
import { vi } from 'vitest';
import type { WorkbookInfo } from '../../../../../shared/workbooks/model';
import { localStore, type WorkbookDatabase } from '../../../../../shared/workbooks/store';

export function workbookTestStore() {
  const rows = new Map<string, WorkbookInfo>(), packages = new Map<string, Uint8Array>();
  const db: WorkbookDatabase = {
    list: async () => structuredClone([...rows.values()]),
    read: vi.fn(async (id: string) => {
      const bytes = packages.get(id);
      return bytes && structuredClone({ info: rows.get(id)!, bytes });
    }),
    mutateBatch: async updates => {
      const changes = [...updates].map(([id, update]) => ({ id, change: update(structuredClone(rows.get(id))) }));
      if (changes.some(item => !item.change)) return false;
      for (const { id, change } of changes) await db.mutate(id, () => change);
      return true;
    },
    mutate: async (id, update) => {
      const change = update(structuredClone(rows.get(id)));
      if (!change) return false;
      const { info, bytes, fork } = change;
      if (fork) {
        rows.set(fork.id, structuredClone(fork));
        packages.set(fork.id, packages.get(id)!);
      }
      if (info) rows.set(id, structuredClone(info));
      else rows.delete(id);
      if (bytes) packages.set(id, bytes.slice());
      else if (bytes === null || fork || !info) packages.delete(id);
      return true;
    },
  };
  return { db, rows, packages, store: localStore(db, randomUUID) };
}
