import { invoke } from '../../api/backend';
import type { QueueJournal, QueueSnapshot, QueueStorage } from './queueJournal';
import { listenGuiEvent } from '../../../../../shared/conversation/backendEvents';

export const queueStorage: QueueStorage = {
  read: () => invoke<QueueSnapshot>('codex_gui_queue_read'),
  save: snapshot => invoke<QueueSnapshot>('codex_gui_queue_save', { snapshot }),
};

/** Share invalidations through the existing native/hosted event stream, without attachment payloads. */
export function watchQueueJournal(journal: QueueJournal, failed: (error: unknown) => void) {
  const sync = (revision?: number) => { void journal.synchronize(revision).catch(failed); };
  return listenGuiEvent<number>('codex-gui-queue-changed', sync, { failed, restored: sync });
}
