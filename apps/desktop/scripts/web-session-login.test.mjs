import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const rust = readFileSync(new URL('../src-tauri/src/web_session_login.rs', import.meta.url), 'utf8');
const source = /const SESSION_CAPTURE_SCRIPT: &str = r#"([\s\S]+?)"#;/.exec(rust)[1];
const flush = () => new Promise(resolve => setImmediate(resolve));
const emit = (target, type, fields) => target.dispatchEvent(Object.assign(new Event(type), fields));
const response = (body = {}) => ({ ok: true, json: async () => body });

function fixture({ modern = false, frame = false, origin = 'https://chatgpt.com', readyState = 'complete' } = {}) {
  const window = new EventTarget();
  window.top = frame ? {} : window;
  if (modern) window.navigation = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false, readyState });
  const location = { href: origin + '/', origin, replace: vi.fn() };
  const route = vi.fn(function (_state, _title, url) {
    if (this !== history) throw new TypeError('Invalid receiver');
    location.href = new URL(url, location.href).href;
    if (modern) emit(window.navigation, 'currententrychange');
  });
  const history = Object.create({ pushState: route, replaceState: route });
  // The isolated context has no browser session, real network or host timers.
  const fetch = vi.fn(async () => response());
  const timer = vi.fn();
  const context = { window, document, location, history, fetch, TextEncoder, btoa, queueMicrotask,
    AbortController, setInterval: timer, setTimeout: timer };
  const install = () => runInNewContext(source, context);
  install();
  return { ...context, install, route, timer };
}

it('checks once on document readiness, ignores hidden tabs and retries failures only on a new event', async () => {
  const { fetch, document, window, install, timer } = fixture({ readyState: 'loading' });
  install();
  emit(window, 'focus');
  await flush();
  expect(fetch).not.toHaveBeenCalled();
  fetch.mockRejectedValueOnce(new Error('offline'));
  document.readyState = 'interactive';
  emit(document, 'DOMContentLoaded');
  await flush();
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith('/api/auth/session', expect.objectContaining({
    credentials: 'include', cache: 'no-store', signal: expect.any(AbortSignal),
  }));
  document.hidden = true;
  emit(document, 'visibilitychange');
  emit(window, 'focus');
  await flush();
  expect(fetch).toHaveBeenCalledOnce();
  document.hidden = false;
  emit(document, 'visibilitychange');
  emit(window, 'focus');
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(timer).not.toHaveBeenCalled();
});

it.each([true, false])('coalesces SPA events and cancels queued work after success (Navigation API %s)', async modern => {
  const { fetch, history, window, location, route, timer } = fixture({ modern });
  let resolve;
  fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await flush();
  history.pushState({}, '', '/login');
  history.replaceState({}, '', '/callback');
  emit(window, 'focus');
  await flush();
  expect(fetch).toHaveBeenCalledOnce();
  resolve(response());
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  history.replaceState({ changed: true }, '', '/callback');
  emit(window, 'popstate');
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  location.href += '#done';
  emit(window, 'hashchange');
  await flush();
  emit(window, 'focus');
  resolve(response({ accessToken: 'mock-session' }));
  await flush();
  expect(location.replace).toHaveBeenCalledOnce();
  expect(fetch.mock.calls[2][1].signal.aborted).toBe(true);
  expect(history.pushState).toBe(route);
  expect(Object.hasOwn(history, 'replaceState')).toBe(false);
  emit(window, 'focus');
  history.pushState({}, '', '/new');
  await flush();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(timer).not.toHaveBeenCalled();
});

it('aborts on close and ignores a response delivered after the page is gone', async () => {
  const { fetch, window, history, location, route } = fixture();
  let resolve;
  fetch.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  await flush();
  emit(window, 'focus');
  emit(window, 'pagehide', { persisted: false });
  expect(fetch.mock.calls[0][1].signal.aborted).toBe(true);
  expect(history.replaceState).toBe(route);
  resolve(response({ accessToken: 'mock-session' }));
  emit(window, 'pageshow');
  emit(window, 'focus');
  await flush();
  expect(location.replace).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledOnce();
});

it('reinstalls once after a back-forward cache restore and preserves later page-owned history changes', async () => {
  const { fetch, window, history } = fixture();
  await flush();
  emit(window, 'pagehide', { persisted: true });
  emit(window, 'pageshow', { persisted: true });
  emit(window, 'pageshow', { persisted: true });
  await flush();
  expect(fetch).toHaveBeenCalledTimes(2);
  const owned = vi.fn();
  history.pushState = owned;
  emit(window, 'pagehide', { persisted: false });
  expect(history.pushState).toBe(owned);
});

it.each([{ frame: true }, { origin: 'https://example.test' }])('ignores unrelated documents %o', async options => {
  const { fetch, window, history, route } = fixture(options);
  emit(window, 'focus');
  await flush();
  expect(fetch).not.toHaveBeenCalled();
  expect(history.pushState).toBe(route);
});
