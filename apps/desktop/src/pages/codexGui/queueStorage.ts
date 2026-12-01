import { invoke } from '../../api/backend';
import type { QueueJournal, QueueSnapshot, QueueStorage } from './queueJournal';
import { subscribeGuiEvent } from '../../../../../shared/conversation/webEvents';

export const queueStorage: QueueStorage = {
  read: () => invoke<QueueSnapshot>('codex_gui_queue_read'),
  save: snapshot => invoke<QueueSnapshot>('codex_gui_queue_save', { snapshot }),
};

/** Share invalidations through the existing native/hosted event stream, without attachment payloads. */
export function watchQueueJournal(journal: QueueJournal, failed: (error: unknown) => void) {
  let active = true;
  let unlisten: (() => void) | undefined;
  void subscribeGuiEvent<number>('codex-gui-queue-changed', revision => {
    if (active) void journal.synchronize(revision).catch(failed);
  }).then(stop => { if (active) unlisten = stop; else stop(); }).catch(failed);
  return () => { active = false; unlisten?.(); };
}
