import type { MapReply, MapTopic, MapUpdate } from '../../../shared/mind-map/model';

interface Entry extends MapReply { name: string; modified: number }

/** Account service fixture for independent revisions, with exactly the same metadata-only listing as v1. */
export class MapCatalog {
  files = new Map<string, Entry>();
  reads = 0;
  requests: MapUpdate[] = [];

  list() {
    this.reads++;
    const files = Array.from(this.files.entries()).filter(([, file]) => !file.deleted)
      .map(([id, { revision, name, modified }]) => ({ id, revision, name, modified }));
    return { files };
  }

  exchange(input: MapUpdate): MapReply {
    const id = input.fileId!;
    if (!id) throw new Error('A file ID is required');
    this.requests.push(input);
    const file = this.files.get(id) ?? {
      document: null, revision: 0, name: '', modified: 0, replicas: {}, conflict: false,
    };
    if (!input.document && !input.deleted) return file;
    if (input.revision !== file.revision) return { ...file, conflict: true };
    const next = { ...file, name: input.name ?? file.name, revision: file.revision + 1,
      document: input.document ?? null, deleted: !!input.deleted, modified: Date.now() };
    this.files.set(id, next);
    return next;
  }

  seed(id: string, name: string, document: MapTopic) {
    this.files.set(id, { name, document, revision: 1, modified: 0, conflict: false, replicas: {} });
  }
}
