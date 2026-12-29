import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { watchServiceSession } from './sessionUpdates';

const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { invoke.mockReset(); vi.useRealTimers(); });

it('observes an accepted display change without exposing write arguments or a WebView', async () => {
  const update = vi.fn(), unavailable = vi.fn();
  const pending = { ticket: 't', pending: true };
  const done = { ticket: 't', pending: false, snapshot: { privacyScreen: true } };
  invoke.mockResolvedValueOnce(pending).mockResolvedValueOnce(done);
  watchServiceSession({ operation: 'remoteDesktopPrivacy', id: 'worker', ticket: 't', enabled: false }, update, unavailable);
  await vi.advanceTimersByTimeAsync(3000);
  expect(update.mock.calls).toEqual([[pending], [done]]);
  expect(invoke).toHaveBeenCalledTimes(2);
  for (const args of invoke.mock.calls) {
    expect(args).toEqual(['remote_desktop_privacy', { id: 'worker', ticket: 't' }]);
  }
  expect(unavailable).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('keeps at most one worker call in flight and ignores a late lease response after cancellation', async () => {
  const update = vi.fn(), unavailable = vi.fn();
  let finish!: () => void;
  invoke.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  const expiresAt = Date.now() + 10_000;
  const stop = watchServiceSession({ operation: 'remoteDesktopStatus', id: 'worker', expiresAt }, update, unavailable);
  await vi.advanceTimersByTimeAsync(5000);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('remote_desktop_renew', { id: 'worker', expiresAt });
  stop();
  finish();
  await vi.advanceTimersByTimeAsync(5000);
  expect(invoke).toHaveBeenCalledOnce();
  expect(update).not.toHaveBeenCalled();
  expect(unavailable).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it('never extends the coordinator expiry and stops on lease failure', async () => {
  const update = vi.fn(), unavailable = vi.fn();
  invoke.mockResolvedValueOnce(null).mockResolvedValueOnce({ closed: false });
  const expiresAt = Date.now() + 1000;
  watchServiceSession({ operation: 'remoteDesktopStatus', id: 'worker', expiresAt }, update, unavailable);
  await vi.advanceTimersByTimeAsync(5000);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(update).toHaveBeenCalledExactlyOnceWith({ closed: false });
  expect(unavailable).toHaveBeenCalledOnce();
  expect(vi.getTimerCount()).toBe(0);
});
