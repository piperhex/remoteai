// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

let helper: typeof import('./hostedNotifications');
const event = { requestId: 'event-1', threadId: 'thread-1', title: 'Reply' };
const requestPermission = vi.fn();
const constructor = vi.fn();
class FakeNotification {
  static permission: NotificationPermission = 'default';
  static requestPermission = requestPermission;
  onclick?: () => void;
  close = vi.fn();
  constructor(title: string, options: NotificationOptions) { constructor(title, options); }
}
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks(); localStorage.clear();
  FakeNotification.permission = 'default';
  vi.stubGlobal('Notification', FakeNotification);
  vi.stubGlobal('isSecureContext', true);
  helper = await import('./hostedNotifications');
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('HTTP without Notification never asks permission or constructs a system notification', async () => {
  vi.stubGlobal('isSecureContext', false); vi.stubGlobal('Notification', undefined);
  expect(await helper.enableBrowserNotifications()).toBe('insecure');
  expect(helper.showBrowserNotification(event, 'Done', vi.fn())).toBeUndefined();
  expect(requestPermission).not.toHaveBeenCalled(); expect(constructor).not.toHaveBeenCalled();
  expect(localStorage.length).toBe(0);
});

it('never implicitly opts in, including when browser permission was already granted', () => {
  FakeNotification.permission = 'granted';
  expect(helper.browserNotificationState()).toBe('ready');
  expect(helper.showBrowserNotification(event, 'Done', vi.fn())).toBeUndefined();
  expect(requestPermission).not.toHaveBeenCalled(); expect(constructor).not.toHaveBeenCalled();
});

it('requests at most once across overlapping clicks and reloads after dismissing the permission prompt', async () => {
  let finish!: (value: NotificationPermission) => void;
  requestPermission.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const first = helper.enableBrowserNotifications(); const second = helper.enableBrowserNotifications();
  expect(requestPermission).toHaveBeenCalledOnce(); finish('default');
  expect(await first).toBe('prompted'); expect(await second).toBe('prompted');
  vi.resetModules(); helper = await import('./hostedNotifications');
  expect(await helper.enableBrowserNotifications()).toBe('prompted');
  expect(requestPermission).toHaveBeenCalledOnce();
});

it('preserves denial and rejected permission calls without repeated prompts', async () => {
  FakeNotification.permission = 'denied';
  expect(await helper.enableBrowserNotifications()).toBe('denied');
  expect(requestPermission).not.toHaveBeenCalled();
  FakeNotification.permission = 'default'; requestPermission.mockRejectedValue(new Error('Unavailable'));
  expect(await helper.enableBrowserNotifications()).toBe('unavailable');
  expect(await helper.enableBrowserNotifications()).toBe('prompted');
  expect(requestPermission).toHaveBeenCalledOnce();
});

it('enables only after a user choice, clicks the exact thread, and respects opt-out', async () => {
  FakeNotification.permission = 'granted';
  expect(await helper.enableBrowserNotifications()).toBe('enabled');
  const open = vi.fn(); vi.spyOn(window, 'focus').mockImplementation(() => {});
  const shown = helper.showBrowserNotification(event, 'Done', open)!;
  expect(constructor).toHaveBeenCalledExactlyOnceWith('Reply', { body: 'Done', tag: 'thread-1' });
  shown.onclick!(new Event('click')); expect(open).toHaveBeenCalledOnce();
  helper.disableBrowserNotifications(); expect(helper.browserNotificationState()).toBe('ready');
  expect(helper.showBrowserNotification(event, 'Done', open)).toBeUndefined();
  expect(requestPermission).not.toHaveBeenCalled();
});

it('uses fallback status after system delivery fails without changing saved user preferences', async () => {
  FakeNotification.permission = 'granted'; await helper.enableBrowserNotifications();
  const saved = { ...localStorage }; helper.markBrowserNotificationUnavailable();
  expect(helper.browserNotificationState()).toBe('unavailable'); expect({ ...localStorage }).toEqual(saved);
});

it('keeps permission and opt-in state usable when browser storage is unavailable', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('Storage blocked'); });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('Storage blocked'); });
  requestPermission.mockImplementation(async () => { FakeNotification.permission = 'granted'; return 'granted'; });
  expect(await helper.enableBrowserNotifications()).toBe('enabled');
  helper.disableBrowserNotifications(); expect(helper.browserNotificationState()).toBe('ready');
  expect(await helper.enableBrowserNotifications()).toBe('enabled');
  expect(requestPermission).toHaveBeenCalledOnce();
});

it('accepts valid completions once and rejects malformed navigation', () => {
  const accept = helper.completionHistory(); const open = vi.fn();
  expect(accept(event)).toBe(true); expect(accept(event)).toBe(false);
  expect(accept({ ...event, requestId: '', title: 'Other' })).toBe(false);
  expect(accept({ ...event, requestId: 'next' })).toBe(true);
  const stop = helper.subscribeHostedNotificationNavigation(open);
  helper.openHostedNotification(event); expect(open).toHaveBeenCalledExactlyOnceWith(event);
  window.dispatchEvent(new CustomEvent('remoteai-hosted-notification-open', { detail: { url: 'https://external.test' } }));
  expect(open).toHaveBeenCalledOnce(); stop(); helper.openHostedNotification(event);
  expect(open).toHaveBeenCalledOnce();
});

it('clears hidden-tab counts and preserves a title subsequently changed by another feature', () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  document.title = 'Remote AI'; const title = helper.unreadCompletionTitle();
  title.add(); title.add(); expect(document.title).toBe('[2] Remote AI');
  title.clear(); expect(document.title).toBe('Remote AI');
  title.add(); document.title = 'Changed by another page'; title.clear();
  expect(document.title).toBe('Changed by another page');
});
