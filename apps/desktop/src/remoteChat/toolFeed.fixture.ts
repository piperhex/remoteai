import type { WatchGuiTool } from '../../../../shared/remote-chat/toolUpdates';

interface Watch {
  body: Record<string, unknown>;
  receive: (data: unknown) => void;
  unavailable: () => void;
}

/** A push-only peer. Tests can advance any amount of clock time without producing an update. */
export class ToolFeed {
  readonly watches = new Set<Watch>();
  readonly watch: WatchGuiTool = (body, callback, unavailable) => {
    const item = { body, receive: callback as (data: unknown) => void, unavailable };
    this.watches.add(item);
    return () => { this.watches.delete(item); };
  };
  push(operation: string, data: unknown, filter: Record<string, unknown> = {}) {
    for (const item of this.watches) {
      if (item.body.operation === operation && Object.entries(filter).every(([key, value]) =>
        item.body[key] === value)) item.receive(data);
    }
  }
}

export const updates = new ToolFeed();

// Begin with the legacy snapshot, then let tests inject live frames after the connection is restored.
export const initialAndUpdates: WatchGuiTool = (body, receive, unavailable) => {
  const stop = updates.watch(body, receive, unavailable);
  unavailable();
  return stop;
};
