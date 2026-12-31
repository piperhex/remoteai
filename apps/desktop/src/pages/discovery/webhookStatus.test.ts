import { describe, expect, it, vi } from 'vitest';
import { webhookClient, type WebhookRequest } from '../../../../../shared/webhooks/protocol';
import { webhookSource } from '../../../../../shared/webhooks/reference';

const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const first = id(1);
const second = id(2);
const other = id(3);
const row = (id: string, handled: boolean | null) => ({ id, handled });
const ok = (data: unknown) => ({ status: 200, data });
const initial = ok({ inboxStatuses: true, computers: [], hooks: [], index: [row(first, false), row(second, true)] });

function fixture(ids = [first, second]) {
  const send = vi.fn<(request?: WebhookRequest) => Promise<{ status: number; data: unknown }>>();
  const client = webhookClient('https://account.example.test', send);
  const selection = new Set(ids);
  const source = webhookSource(client, selection);
  const controller = new AbortController();
  const query = (messageIds?: string[], offset?: number) =>
    source.perform({ action: 'getStatus', messageIds, offset }, controller.signal);
  return { client, query, controller, send, selection };
}

describe('live Webhook status queries', () => {
  it('only queries selected IDs, in order, with no headers, bodies or implicit writes', async () => {
    const { client, query, send, selection } = fixture();
    send.mockResolvedValueOnce(initial);
    await client.snapshot();
    selection.add(other);
    for (const ids of [[], [first, other], [first, first]]) {
      expect(await query(ids)).toEqual({ status: 'invalid' });
    }
    for (const offset of [-1, 1.5, 2]) expect(await query(undefined, offset)).toEqual({ status: 'invalid' });
    expect(await query([first], 0)).toEqual({ status: 'invalid' });
    expect(send).toHaveBeenCalledTimes(1);
    send.mockResolvedValueOnce(ok({ statuses: [{ ...row(first, true), threadId: 'private' }, row(second, null)] }))
      .mockResolvedValueOnce(ok({ statuses: [row(second, false), row(first, false)] }));
    expect(await query()).toEqual({ status: 'statuses', messages: [row(first, true), row(second, null)] });
    expect(await query([second, first]))
      .toEqual({ status: 'statuses', messages: [row(second, false), row(first, false)] });
    expect(send.mock.calls.slice(1)).toEqual([
      [{ action: 'inboxStatuses', ids: [first, second] }], [{ action: 'inboxStatuses', ids: [second, first] }],
    ]);
  });

  it('uses the immutable selection for paging even when messages have been deleted', async () => {
    const ids = Array.from({ length: 201 }, (_, i) => id(i + 1));
    const { client, query, send } = fixture(ids);
    send.mockResolvedValueOnce(initial);
    await client.snapshot();
    const page = ids.slice(0, 200).map(id => row(id, null));
    const last = [row(ids[200], false)];
    send.mockResolvedValueOnce(ok({ statuses: page })).mockResolvedValueOnce(ok({ statuses: last }));
    expect(await query(ids)).toEqual({ status: 'invalid' });
    expect(await query()).toEqual({ status: 'statuses', messages: page, nextOffset: 200 });
    expect(await query(undefined, 200)).toEqual({ status: 'statuses', messages: last });
    expect(send.mock.calls.slice(1)).toEqual([
      [{ action: 'inboxStatuses', ids: ids.slice(0, 200) }], [{ action: 'inboxStatuses', ids: ids.slice(200) }],
    ]);
  });

  it('never interprets bad replies, errors or account revocation as pending or deleted', async () => {
    const { client, query, send, controller } = fixture();
    send.mockResolvedValueOnce(initial);
    await client.snapshot();
    for (const statuses of [[], [{ id: first }], [row(other, false)], [{ id: first, handled: 0 }]]) {
      send.mockResolvedValueOnce(ok({ statuses }));
      expect(await query([first])).toEqual({ status: 'unavailable' });
    }
    send.mockRejectedValueOnce(new Error('offline'));
    expect(await query([first])).toEqual({ status: 'unavailable' });
    send.mockImplementationOnce(async () => {
      controller.abort();
      return ok({ statuses: [row(first, true)] });
    });
    expect(await query([first])).toEqual({ status: 'unavailable' });
    send.mockClear();
    expect(await query()).toEqual({ status: 'unavailable' });
    expect(send).not.toHaveBeenCalled();
  });

  it('uses fresh index pages on servers without targeted reads, exposing only the selection', async () => {
    const { query, send } = fixture();
    const index = (index: unknown[], nextCursor?: string) => ok({ index, nextCursor, computers: [], hooks: [] });
    send.mockResolvedValueOnce(index([row(other, true), row(second, false)], 'next'))
      .mockResolvedValueOnce(index([row(first, true)]))
      .mockResolvedValueOnce(index([row(first, false)]));
    expect(await query()).toEqual({ status: 'statuses', messages: [row(first, true), row(second, false)] });
    expect(await query()).toEqual({ status: 'statuses', messages: [row(first, false), row(second, null)] });
    expect(send.mock.calls).toEqual([[undefined], [{ action: 'inboxIndex', cursor: 'next' }], [undefined]]);
  });
});
