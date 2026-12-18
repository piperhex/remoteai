import { describe, expect, it, vi } from 'vitest';
import { desktopOpenHost, subscribeToOpens, type DesktopOpenHost, type DesktopOpenRequest } from './transport';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const first: DesktopOpenRequest = { kind: 'document', name: 'Draft.md', id: 'one' };
const second: DesktopOpenRequest = { kind: 'website', url: 'https://example.org/' };

function source(...queue: DesktopOpenRequest[]) {
  let wake!: () => void;
  const stop = vi.fn();
  const take = vi.fn<DesktopOpenHost['take']>(async () => queue.shift() ?? null);
  const host = { ...desktopOpenHost, take, listen: async (fn: () => void) => { wake = fn; return stop; } };
  return { host, stop, take, wake: () => wake() };
}

describe('desktop launch delivery', () => {
  it('does not revoke a document grant while the editor is still processing it', async () => {
    const { host, take, wake, stop } = source(first, second);
    const hold = deferred<void>();
    const done = deferred<void>();
    const delivered: DesktopOpenRequest[] = [];
    const off = subscribeToOpens(host, async item => {
      delivered.push(item);
      if (item === first) await hold.promise;
      else done.resolve();
    }, vi.fn());
    await vi.waitFor(() => expect(delivered).toEqual([first]));
    wake(); wake();
    expect(take).toHaveBeenCalledTimes(1);
    hold.resolve();
    await done.promise;
    expect(delivered).toEqual([first, second]);
    off();
    await Promise.resolve();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it.each(['empty', 'rejected'])('retains an event arriving during the last %s read', async result => {
    const { host, take, wake } = source(second);
    const last = deferred<DesktopOpenRequest | null>();
    take.mockReturnValueOnce(last.promise);
    const deliver = vi.fn(async () => {});
    const failed = vi.fn();
    const off = subscribeToOpens(host, deliver, failed);
    await vi.waitFor(() => expect(take).toHaveBeenCalledOnce());
    wake();
    if (result === 'empty') last.resolve(null);
    else last.reject('busy');
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledOnce());
    expect(deliver).toHaveBeenCalledWith(second, expect.any(AbortSignal));
    expect(failed).toHaveBeenCalledTimes(result === 'empty' ? 0 : 1);
    off();
  });

  it('drains startup even without events and reports a failed item before continuing', async () => {
    const { host } = source(first, second);
    const deliver = vi.fn(async (item: DesktopOpenRequest) => { if (item === first) throw 'tooLarge'; });
    const failed = vi.fn();
    const off = subscribeToOpens({ ...host, listen: async () => { throw Error('offline'); } }, deliver, failed);
    await vi.waitFor(() => expect(deliver).toHaveBeenCalledTimes(2));
    expect(failed).toHaveBeenCalledWith('tooLarge');
    off();
  });

  it('stops a late subscription before it can consume a launch after unmount', async () => {
    const { host, take, stop } = source(first);
    const pending = deferred<() => void>();
    const off = subscribeToOpens({ ...host, listen: () => pending.promise }, vi.fn(), vi.fn());
    off();
    pending.resolve(stop);
    await vi.waitFor(() => expect(stop).toHaveBeenCalledOnce());
    expect(take).not.toHaveBeenCalled();
  });
});
