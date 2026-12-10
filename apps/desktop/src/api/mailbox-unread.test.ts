import { expect, it, vi } from 'vitest';
import { InboxUnread, type InboxCounts } from '../../../../shared/mailbox/inboxUnread';

it('counts all linked inboxes and preserves only unavailable accounts on a partial refresh', async () => {
  const load = vi.fn<() => Promise<{ counts: InboxCounts }>>();
  const unread = new InboxUnread(load);
  const stop = unread.subscribe(() => {});
  for (const [counts, total] of [
    [{ a: 107, b: 2 }, 109], [{ a: null, b: 1 }, 108], [{ b: 0 }, 0],
  ] as const) {
    load.mockResolvedValueOnce({ counts });
    await unread.refresh();
    expect(unread.snapshot()).toBe(total);
  }
  stop();
  await unread.refresh();
  expect(load).toHaveBeenCalledTimes(3);
});

it('coalesces reads during a poll and discards its out-of-date result', async () => {
  let finish!: (value: { counts: InboxCounts }) => void;
  const load = vi.fn<() => Promise<{ counts: InboxCounts }>>(() => Promise.resolve({ counts: { inbox: 1 } }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const unread = new InboxUnread(load);
  const frames: number[] = [];
  unread.subscribe(() => frames.push(unread.snapshot()));
  const pending = unread.refresh();
  unread.invalidate();
  unread.invalidate();
  await unread.refresh();
  expect(load).toHaveBeenCalledTimes(1);
  finish({ counts: { inbox: 3 } });
  await pending;
  expect(frames).toEqual([1]);
  expect(load).toHaveBeenCalledTimes(2);
});
