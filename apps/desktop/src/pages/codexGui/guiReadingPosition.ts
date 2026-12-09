import type { Thread, Turn } from '../../../../../shared/conversation/types';
import type { ThreadReadingPosition } from '../../../../../shared/chat/threadScrollPosition';
import type { MessageCursor } from './messageWindow';

export interface GuiReadingPosition extends ThreadReadingPosition { start?: MessageCursor }

export function hasMessageCursor(turns: Turn[] | undefined, cursor: MessageCursor | undefined) {
  return Boolean(cursor && turns?.find(turn => turn.id === cursor.turnId)
    ?.items.some(item => item.id === cursor.itemId));
}

/** Reconcile only after the authoritative page arrives. A transient empty view cannot disprove an anchor. */
export function reconcileReadingPosition(thread: Thread, reading: GuiReadingPosition, pageStart?: MessageCursor) {
  if (!thread.turns) return reading;
  const sameWindow = hasMessageCursor(thread.turns, reading.start);
  const anchor = reading.messageId;
  if (!anchor) return sameWindow ? reading : undefined;
  for (const turn of thread.turns) {
    const review = anchor === 'review:' + turn.id;
    const item = review ? turn.items[0]
      : turn.items.find(entry => entry.id === anchor || 'process:' + turn.id + ':' + entry.id === anchor);
    if (item) return sameWindow ? reading : { ...reading, start: { turnId: turn.id, itemId: item.id } };
    if (review) return sameWindow ? reading : { ...reading, start: pageStart };
  }
  // If only the row disappeared, the saved offset still belongs to this window. An evicted window opens at latest.
  return sameWindow ? { ...reading, messageId: undefined } : undefined;
}
