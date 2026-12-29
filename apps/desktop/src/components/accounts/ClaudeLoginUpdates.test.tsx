// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ClaudeAccountTransport } from '../../../../../shared/accounts/claudeAccounts';
import { useClaudeLogin } from '../../../../../shared/accounts/useClaudeLogin';
import { ToolFeed } from '../../remoteChat/toolFeed.fixture';

const loginId = 'a'.repeat(32);
const starting = { loginId, status: 'starting' };
const complete = { loginId, status: 'complete' };
const saved = vi.fn();
const request = vi.fn();
const feed = new ToolFeed();
let root: Root;
let login: ReturnType<typeof useClaudeLogin>;

function Fixture({ transport }: { transport: ClaudeAccountTransport }) {
  login = useClaudeLogin({ transport, onSaved: saved });
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  request.mockReset().mockResolvedValue(starting);
  saved.mockReset();
  root = createRoot(document.createElement('div'));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  expect(feed.watches.size).toBe(0);
});

it('observes only the current attempt and retires the watch on completion', async () => {
  await act(async () => root.render(<Fixture transport={{ request, watch: feed.watch }} />));
  await act(async () => login.start('cli'));
  expect([...feed.watches][0].body).toEqual({ operation: 'claudeLogin', loginId });
  await act(async () => feed.push('claudeLogin', { ...complete, loginId: 'stale' }));
  await act(async () => vi.advanceTimersByTimeAsync(600_000));
  expect(request).toHaveBeenCalledOnce();
  expect(saved).not.toHaveBeenCalled();
  await act(async () => feed.push('claudeLogin', { ...starting, status: 'waiting' }));
  await act(async () => login.submit('test'));
  expect(request).toHaveBeenCalledTimes(2);
  await act(async () => { feed.push('claudeLogin', complete); feed.push('claudeLogin', complete); });
  expect(saved).toHaveBeenCalledOnce();
  expect(feed.watches.size).toBe(0);
});

it('releases the subscription on back and ignores late frames', async () => {
  await act(async () => root.render(<Fixture transport={{ request, watch: feed.watch }} />));
  await act(async () => login.start('pkce'));
  const stale = [...feed.watches][0].receive;
  await act(async () => login.back());
  await act(async () => stale(complete));
  expect(request).toHaveBeenLastCalledWith({ action: 'cancel', loginId });
  expect(saved).not.toHaveBeenCalled();
  expect(feed.watches.size).toBe(0);
});

it('reads an older host once and again after explicit submission without starting a timer', async () => {
  await act(async () => root.render(<Fixture transport={{ request }} />));
  await act(async () => login.start('cli'));
  await act(async () => vi.advanceTimersByTimeAsync(120_000));
  expect(request.mock.calls.map(([body]) => body.action)).toEqual(['start', 'poll']);
  request.mockResolvedValue(complete);
  await act(async () => login.submit('test'));
  expect(saved).toHaveBeenCalledOnce();
});
