import { describe, expect, it, vi } from 'vitest';
import { indexPath, webhookClient, type WebhookRequest } from '../../../../../shared/webhooks/protocol';

const host = 'https://account.example.test';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const first = id(1);
const second = id(2);
const status = (id: string, handled = false) => ({ id, handled });
const row = (key: string) => ({ id: key, hookId: id(5), deviceId: id(6), cwd: '/code', title: 'Review ' + key,
  source: 'Reviews', createdAt: '2026-12-31T01:01:01Z' });
const full = (id: string) => ({ ...row(id), message: 'full ' + id, handled: false });
const ok = (data: unknown) => ({ status: 200, data });
const index = (...index: unknown[]) => ok({ index, hooks: [], computers: [] });

function fixture() {
  const send = vi.fn<(request?: WebhookRequest) => Promise<{ status: number; data: unknown }>>();
  return { send, client: webhookClient(host, send) };
}

describe('Webhook status index', () => {
  it('syncs all status pages without headers, uses request order and fetches only missing IDs', async () => {
    expect(indexPath).toBe('/api/v1/account/webhooks?inbox=index');
    const { client, send } = fixture();
    send.mockResolvedValueOnce(ok({ index: [status(first)], hooks: [], computers: [], nextCursor: 'next' }))
      .mockResolvedValueOnce(index(status(second, true), status(id(3))))
      .mockResolvedValueOnce(ok({ headers: [row(second), row(first)] }))
      .mockResolvedValueOnce(ok({ headers: [row(id(3))] }));
    expect((await client.snapshot()).messages).toEqual([status(first), status(second, true), status(id(3))]);
    expect(client.pending.snapshot()).toBe(2);
    const [a, b] = await Promise.all([client.headers([first, second]), client.headers([second, id(3)])]);
    expect(a).toEqual([row(first), row(second)]);
    expect(b).toEqual([row(second), row(id(3))]);
    expect(await client.headers([second, first])).toEqual([row(second), row(first)]);
    expect(send.mock.calls).toEqual([[undefined], [{ action: 'inboxIndex', cursor: 'next' }],
      [{ action: 'inboxHeaders', ids: [first, second] }], [{ action: 'inboxHeaders', ids: [id(3)] }]]);
  });

  it('shares a pending body read and overlays the latest status and confirmed forwarding device', async () => {
    const { client, send } = fixture();
    let finish!: () => void;
    const changed = { ...status(first, true), threadId: 'thread', forwardDeviceId: id(7) };
    send.mockResolvedValueOnce(index(status(first)))
      .mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(ok(full(first))); }))
      .mockResolvedValueOnce(index(changed))
      .mockResolvedValueOnce(index(status(first)));
    await client.snapshot();
    const a = client.open(first);
    const b = client.open(first);
    await client.snapshot();
    finish();
    for (const pending of [a, b, client.open(first)]) {
      expect(await pending).toEqual({ ...full(first), ...changed, deviceId: id(7), cwd: undefined });
    }
    expect(client.pending.snapshot()).toBe(0);
    await client.snapshot();
    expect(await client.open(first)).toEqual(full(first));
    expect(client.pending.snapshot()).toBe(1);
    expect(send.mock.calls).toEqual([[undefined], [{ action: 'open', id: first }], [undefined], [undefined]]);
  });

  it('does not retain failed reads, out-of-scope fields, removed IDs or bodies from a different session', async () => {
    const { client, send } = fixture();
    send.mockResolvedValueOnce(index(status(first)))
      .mockResolvedValueOnce(ok({ headers: [row(second)] }))
      .mockResolvedValueOnce(ok({ headers: [{ ...row(first), message: 'not a body', key: 'private' }] }))
      .mockResolvedValueOnce(ok(full(second)))
      .mockResolvedValueOnce({ status: 503, data: {} })
      .mockResolvedValueOnce(ok(full(first)))
      .mockResolvedValueOnce(index())
      .mockResolvedValueOnce(index(status(first)))
      .mockResolvedValueOnce(ok({ ...full(first), message: 'new account' }));
    await client.snapshot();
    await expect(client.headers([first])).rejects.toThrow();
    expect(await client.headers([first])).toEqual([row(first)]);
    await expect(client.open(first)).rejects.toThrow();
    await expect(client.open(first)).rejects.toThrow();
    expect(await client.open(first)).toEqual(full(first));
    await client.snapshot();
    await expect(client.open(first)).rejects.toThrow('client.webhooks.batchChanged');
    await expect(client.headers([first])).rejects.toThrow('client.webhooks.batchChanged');
    const other = webhookClient(host, send);
    await other.snapshot();
    expect((await other.open(first)).message).toBe('new account');
    expect(send).toHaveBeenCalledTimes(9);
  });

  it('never restores deleted entries when a header or body arrives late', async () => {
    const { client, send } = fixture();
    let finish!: () => void;
    const waiting = new Promise<void>(resolve => { finish = resolve; });
    send.mockResolvedValueOnce(index(status(first)))
      .mockImplementationOnce(async () => { await waiting; return ok({ headers: [row(first)] }); })
      .mockImplementationOnce(async () => { await waiting; return ok(full(first)); })
      .mockResolvedValueOnce(index());
    await client.snapshot();
    const results = Promise.allSettled([client.headers([first]), client.open(first)]);
    await client.snapshot();
    finish();
    expect((await results).map(row => row.status)).toEqual(['rejected', 'rejected']);
    expect(client.pending.snapshot()).toBe(0);
  });

  it('keeps the last validated status set when pages overlap and isolates search results from it', async () => {
    const { client, send } = fixture();
    send.mockResolvedValueOnce(index(status(first), status(second)))
      .mockResolvedValueOnce(ok({ hooks: [], computers: [], index: [status(first, true)], nextCursor: 'next' }))
      .mockResolvedValueOnce(index(status(first, true)))
      .mockResolvedValueOnce(ok({ index: [status(first, true)], nextCursor: 'search-page' }))
      .mockResolvedValueOnce(index(status(second)))
      .mockResolvedValueOnce(ok(full(first)));
    await client.snapshot();
    await expect(client.snapshot()).rejects.toThrow();
    expect(await client.search('term')).toEqual([first, second]);
    expect(send).toHaveBeenCalledWith({ action: 'inboxIndex', search: 'term', cursor: 'search-page' });
    expect((await client.open(first)).handled).toBe(false);
    expect(client.pending.snapshot()).toBe(2);
  });

  it('serializes an overlapping draft check and dashboard refresh without skipping the newer status read', async () => {
    const { client, send } = fixture();
    let finish!: () => void;
    send.mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(index(status(first))); }))
      .mockResolvedValueOnce(index(status(first, true)));
    const pending = client.snapshot();
    const refresh = client.snapshot();
    expect(send).toHaveBeenCalledTimes(1);
    finish();
    expect((await pending).messages[0].handled).toBe(false);
    expect((await refresh).messages[0].handled).toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    expect(client.pending.snapshot()).toBe(0);
  });

  it('catches a status change between the index and the first body read', async () => {
    const { client, send } = fixture();
    send.mockResolvedValueOnce(index(status(first)))
      .mockResolvedValueOnce(ok({ ...full(first), handled: true }))
      .mockResolvedValueOnce(index(status(first)));
    await client.snapshot();
    expect((await client.open(first)).handled).toBe(true);
    await client.snapshot();
    expect((await client.open(first)).handled).toBe(false);
    expect(send).toHaveBeenCalledTimes(3);
  });

  it('uses old previews only for local searches and still fetches the full body exactly once', async () => {
    const { client, send } = fixture();
    const dashboard = ok({ computers: [], hooks: [], messages: [{ ...full(first), message: 'preview' }] });
    send.mockResolvedValueOnce(dashboard).mockResolvedValueOnce(ok(full(first))).mockResolvedValueOnce(dashboard);
    expect((await client.snapshot()).messages).toEqual([status(first)]);
    expect(await client.headers([first])).toEqual([row(first)]);
    expect(await client.search('PREV')).toEqual([first]);
    expect((await client.open(first)).message).toBe('full ' + first);
    await client.snapshot();
    expect((await client.open(first)).message).toBe('full ' + first);
    expect(send).toHaveBeenCalledTimes(3);
  });
});
