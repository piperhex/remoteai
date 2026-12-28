import { describe, expect, it, vi } from 'vitest';
import { inboxBadge, pendingStore } from '../../../../../shared/webhooks/pending';

describe('Webhook menu count', () => {
  it('caps only Webhook or combined counts and never doubles them on Discover', () => {
    for (const count of [0, 1, 98, 99, 100, 501]) {
      const capped = Math.min(99, count);
      expect(inboxBadge('webhooks', ['webhooks'], 45, count)).toBe(capped);
      expect(inboxBadge('discovery', ['mailbox'], 45, count)).toBe(capped);
      expect(inboxBadge('discover', [], 0, count)).toBe(capped);
      expect(inboxBadge('discover', ['webhooks', 'mailbox'], 45, count)).toBe(0);
      expect(inboxBadge('discovery', ['webhooks'], 45, count)).toBe(45);
      expect(inboxBadge('mailbox', ['mailbox'], 130, count)).toBe(130);
    }
    expect(inboxBadge('discover', [], 12, 10)).toBe(22);
    expect(inboxBadge('discover', [], 12, 90)).toBe(99);
  });

  it('coalesces pushes during polling, ignores stale counts and keeps the last count when offline', async () => {
    let finish!: (value: number) => void;
    const read = vi.fn().mockReturnValueOnce(new Promise<number>(resolve => { finish = resolve; }))
      .mockResolvedValueOnce(7).mockRejectedValue(new Error('offline'));
    const store = pendingStore(read);
    const seen: number[] = [];
    const unsubscribe = store.subscribe(() => { seen.push(store.snapshot()); });
    const started = store.refresh();
    await store.refresh();
    await store.refresh(true);
    await store.refresh(true);
    expect(read).toHaveBeenCalledTimes(1);
    store.begin()(8);
    finish(9);
    await started;
    expect(read).toHaveBeenCalledTimes(2);
    await store.refresh();
    expect(store.snapshot()).toBe(7);
    unsubscribe();
    store.begin()(0);
    expect(seen).toEqual([8, 7]);
  });

  it('ignores a slow, older inbox page when a push has already cleared the badge', async () => {
    const store = pendingStore(async () => 0);
    const finish = store.begin();
    await store.refresh(true);
    finish(2);
    expect(store.snapshot()).toBe(0);
  });
});
