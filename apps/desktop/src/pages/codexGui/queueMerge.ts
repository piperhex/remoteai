import type { GuiState, QueuedMessage } from '../../../../../shared/conversation/types';

type Queue = GuiState['queued'];

function equal(left: QueuedMessage | undefined, right: QueuedMessage | undefined) {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

function mergeThread(base: QueuedMessage[], local: QueuedMessage[], remote: QueuedMessage[]) {
  const previous = new Map(base.map(message => [message.id, message]));
  const current = new Map(local.map(message => [message.id, message]));
  const saved = new Map(remote.map(message => [message.id, message]));
  const unchangedOrder = base.map(message => message.id).join() === remote.map(message => message.id).join();
  const order = unchangedOrder ? [...local, ...remote] : [...remote, ...local];
  const merged: QueuedMessage[] = [];
  for (const id of new Set(order.map(message => message.id))) {
    const before = previous.get(id);
    const ours = current.get(id);
    const theirs = saved.get(id);
    // A removed durable message may already have been sent. Never resurrect it.
    if (before && !theirs) continue;
    if (!ours && equal(before, theirs)) continue;
    // Keep local object identity only for uncontested changes: dispatch uses it as its claim.
    const message = equal(before, theirs) ? ours : theirs ?? ours;
    if (message) merged.push(message);
  }
  return merged;
}

/** Three-way reconciliation preserves new drafts and gives concurrent durable changes precedence. */
export function mergeQueue(base: Queue, local: Queue, remote: Queue): Queue {
  return Object.fromEntries([...new Set([...Object.keys(local), ...Object.keys(remote)])].map(id => [id,
    mergeThread(base[id] ?? [], local[id] ?? [], remote[id] ?? [])]));
}
