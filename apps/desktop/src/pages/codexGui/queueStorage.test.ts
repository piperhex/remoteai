import { beforeEach, expect, it, vi } from 'vitest';
import { subscribeGuiEvent } from '../../../../../shared/conversation/webEvents';
import { QueueJournal } from './queueJournal';
import { watchQueueJournal } from './queueStorage';

vi.mock('../../api/backend', () => ({ invoke: vi.fn() }));
vi.mock('../../../../../shared/conversation/webEvents', () => ({ subscribeGuiEvent: vi.fn() }));
beforeEach(() => vi.resetAllMocks());

it('uses the shared native and hosted event stream and stops processing after disposal', async () => {
  const journal = new QueueJournal(undefined, vi.fn(), vi.fn());
  const sync = vi.spyOn(journal, 'synchronize').mockResolvedValue();
  const unlisten = vi.fn(); const failed = vi.fn();
  vi.mocked(subscribeGuiEvent).mockResolvedValue(unlisten);
  const stop = watchQueueJournal(journal, failed);
  await Promise.resolve();
  const [event, receive] = vi.mocked(subscribeGuiEvent).mock.calls[0];
  expect(event).toBe('codex-gui-queue-changed');
  receive(42); await Promise.resolve();
  expect(sync).toHaveBeenCalledWith(42);
  stop(); receive(43);
  expect(sync).toHaveBeenCalledOnce(); expect(unlisten).toHaveBeenCalledOnce();
  expect(failed).not.toHaveBeenCalled();
});

it('releases a subscription that finishes after the session is disposed', async () => {
  let subscribed!: (stop: () => void) => void;
  vi.mocked(subscribeGuiEvent).mockReturnValue(new Promise(resolve => { subscribed = resolve; }));
  const journal = new QueueJournal(undefined, vi.fn(), vi.fn());
  const stop = watchQueueJournal(journal, vi.fn());
  stop(); const unlisten = vi.fn(); subscribed(unlisten); await Promise.resolve();
  expect(unlisten).toHaveBeenCalledOnce();
});
