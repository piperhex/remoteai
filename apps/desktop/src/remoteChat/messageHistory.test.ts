import { expect, it } from 'vitest';
import { LiveHistory } from './liveHistory';
import { historyNotification } from '../../../../shared/remote-chat/historyNotification';
import { HISTORY_CHANGED } from '../../../../shared/remote-chat/historySync';

const failed = { id: 'failed', status: 'failed', items: [], error: { eventId: 'err', message: 'connection' } };
const waiting = { ...failed, connectionRetry: { errorId: 'err', attempt: 3, retryAtMs: Date.now() + 5000 } };
const snapshot = { id: 'thread', cwd: '', preview: '', updatedAt: 1, turns: [failed] };
const cleared = { method: 'turn/connectionRetry/cleared', params: {
  threadId: snapshot.id, turnId: failed.id, errorId: 'err',
} };

it('uses the current host deadline instead of retaining a stale countdown from before a reconnect', async () => {
  const live = new LiveHistory();
  live.receive({ method: 'turn/completed', params: { threadId: snapshot.id, turn: waiting } });
  const current = await live.read(snapshot.id, async () => ({ thread: snapshot }));
  expect(current.turns?.[0].connectionRetry).toBeUndefined();
  const loading = live.read(snapshot.id, async () => ({ thread: snapshot }));
  live.receive({ method: 'turn/completed', params: { threadId: snapshot.id, turn: { ...waiting,
    connectionRetry: { ...waiting.connectionRetry, attempt: 4 },
  } } });
  expect((await loading).turns?.[0].connectionRetry?.attempt).toBe(4);
});

it('drops only a matching countdown cleared during the first read on a remote host', async () => {
  const live = new LiveHistory();
  const read = () => live.read(snapshot.id, async () => ({ thread: { ...snapshot, turns: [waiting] } }));
  const stale = read();
  live.receive({ ...cleared, params: { ...cleared.params, errorId: 'old' } });
  expect((await stale).turns?.[0].connectionRetry).toEqual(waiting.connectionRetry);
  const current = read();
  live.receive(cleared);
  expect((await current).turns?.[0].connectionRetry).toBeUndefined();
});

it('invalidates host live history after deletion so snapshots cannot restore removed replies', async () => {
  const live = new LiveHistory();
  live.receive({ method: 'turn/completed', params: { threadId: 'thread',
    turn: { id: 'removed', status: 'completed', items: [{ id: 'reply', type: 'agentMessage', text: 'remove' }] } } });
  const event = { method: 'thread/historyChanged', params: { threadId: 'thread' } };
  live.receive(event);
  const thread = { id: 'thread', cwd: '', preview: '', updatedAt: 1, turns: [] };
  expect(await live.read('thread', async () => ({ thread }))).toEqual(thread);
  expect(historyNotification(event)).toEqual({ method: HISTORY_CHANGED,
    params: { threadId: 'thread', reason: 'thread/historyChanged' } });
});
