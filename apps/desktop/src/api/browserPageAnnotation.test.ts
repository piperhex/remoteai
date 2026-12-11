// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { registerPageAnnotation } from '../../../../shared/browser/nativePageAnnotation';

const mocks = vi.hoisted(() => ({ invoke: vi.fn(async (_command: string,
  _args: { request: { token: string; binding: unknown } }) => {}), listen: vi.fn() }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: mocks.invoke }));
vi.mock('@tauri-apps/api/event', () => ({ listen: mocks.listen }));
const cleanups: (() => void)[] = [];
afterEach(async () => { cleanups.splice(0).forEach(stop => stop()); await Promise.resolve(); vi.clearAllMocks(); });

it('accepts only its own page token and stops accepting a selection immediately on cleanup', async () => {
  let receive: (event: { payload: { token: string; label: string } }) => void = () => {};
  const stop = vi.fn();
  mocks.listen.mockImplementation(async (_event, callback) => { receive = callback; return stop; });
  const capture = vi.fn();
  const close = registerPageAnnotation({ id: 'page', kind: 'provider', label: 'menu', searchLabel: ['(', ')'], enabled: true }, capture);
  cleanups.push(close);
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalled());
  const request = mocks.invoke.mock.calls[0][1].request;
  receive({ payload: { token: 'stale', label: 'provider-browser-page' } });
  receive({ payload: { token: request.token, label: 'conversation-browser-page' } });
  expect(capture).not.toHaveBeenCalled();
  receive({ payload: { token: request.token, label: 'provider-browser-page' } });
  expect(capture).toHaveBeenCalledTimes(1);
  close();
  receive({ payload: { token: request.token, label: 'provider-browser-page' } });
  expect(capture).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(stop).toHaveBeenCalled());
  await vi.waitFor(() => expect(mocks.invoke).toHaveBeenLastCalledWith('browser_annotation_menu', {
    request: { id: 'page', kind: 'provider', token: request.token, binding: null },
  }));
});

it('does not register an abandoned listener and cannot activate a disabled action', async () => {
  let registered: ((stop: () => void) => void) | undefined;
  const stop = vi.fn();
  mocks.listen.mockImplementation(() => new Promise(resolve => { registered = resolve; }));
  const capture = vi.fn();
  const close = registerPageAnnotation({ id: 'page', kind: 'provider', label: 'menu', searchLabel: ['(', ')'], enabled: false }, capture);
  close(); registered?.(stop);
  await vi.waitFor(() => expect(stop).toHaveBeenCalled());
  expect(mocks.invoke.mock.calls.every(call => call[1].request.binding === null)).toBe(true);
  expect(capture).not.toHaveBeenCalled();
});
