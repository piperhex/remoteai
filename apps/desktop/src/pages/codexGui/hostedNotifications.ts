export interface CompletionNotification { requestId: string; threadId: string; title: string }
export type BrowserNotificationState = 'insecure' | 'unavailable' | 'denied' | 'prompted' | 'ready' | 'enabled';
const ENABLED_KEY = 'remoteai.hosted.notifications.enabled';
const PROMPTED_KEY = 'remoteai.hosted.notifications.prompted';
const NAVIGATION_EVENT = 'remoteai-hosted-notification-open';
export const BROWSER_NOTIFICATION_CHANGE = 'remoteai-hosted-notification-capability';
const HISTORY_LIMIT = 256;
let enabled = false;
let prompted = false;
let deliveryFailed = false;
let permissionRequest: Promise<BrowserNotificationState> | undefined;

function stored(key: string, fallback: boolean): boolean {
  try { const value = localStorage.getItem(key); return value === null ? fallback : value === 'true'; }
  catch { return fallback; }
}
function save(key: string, value: boolean) {
  try { localStorage.setItem(key, String(value)); } catch { /* Private browsing keeps a session-only choice. */ }
  window.dispatchEvent(new Event(BROWSER_NOTIFICATION_CHANGE));
}

export function browserNotificationState(): BrowserNotificationState {
  if (!window.isSecureContext) return 'insecure';
  if (typeof Notification === 'undefined') return 'unavailable';
  if (deliveryFailed) return 'unavailable';
  if (Notification.permission === 'denied') return 'denied';
  if (Notification.permission === 'granted') return stored(ENABLED_KEY, enabled) ? 'enabled' : 'ready';
  return stored(PROMPTED_KEY, prompted) ? 'prompted' : 'ready';
}

/** Call only from a user gesture. Dismissed and denied prompts are never automatically repeated. */
export async function enableBrowserNotifications(): Promise<BrowserNotificationState> {
  if (permissionRequest) return permissionRequest;
  const state = browserNotificationState();
  if (state !== 'ready') return state;
  if (Notification.permission === 'granted') {
    enabled = true; save(ENABLED_KEY, true); return 'enabled';
  }
  prompted = true; save(PROMPTED_KEY, true);
  permissionRequest = (async () => {
    try {
      if (await Notification.requestPermission() === 'granted') { enabled = true; save(ENABLED_KEY, true); }
      return browserNotificationState();
    } catch { return 'unavailable' as const; }
  })().finally(() => { permissionRequest = undefined; });
  return permissionRequest;
}

export function disableBrowserNotifications() { enabled = false; save(ENABLED_KEY, false); }

export function markBrowserNotificationUnavailable() {
  deliveryFailed = true;
  window.dispatchEvent(new Event(BROWSER_NOTIFICATION_CHANGE));
}

/** Notification clicks carry only a validated thread identifier, never an external URL. */
export function openHostedNotification(target: CompletionNotification) {
  window.dispatchEvent(new CustomEvent(NAVIGATION_EVENT, { detail: target }));
}

export function subscribeHostedNotificationNavigation(open: (target: CompletionNotification) => void) {
  const receive = (event: Event) => {
    const value: unknown = (event as CustomEvent<unknown>).detail;
    if (isCompletionNotification(value)) open(value);
  };
  window.addEventListener(NAVIGATION_EVENT, receive);
  return () => window.removeEventListener(NAVIGATION_EVENT, receive);
}

export function isCompletionNotification(value: unknown): value is CompletionNotification {
  if (!value || typeof value !== 'object') return false;
  const event = value as Record<string, unknown>;
  return ['requestId', 'threadId', 'title'].every(key =>
    typeof event[key] === 'string' && event[key].trim().length > 0 && event[key].length <= 512);
}

export function completionHistory() {
  const recent = new Set<string>();
  return (value: unknown): value is CompletionNotification => {
    if (!isCompletionNotification(value) || recent.has(value.requestId)) return false;
    recent.add(value.requestId);
    if (recent.size > HISTORY_LIMIT) recent.delete(recent.values().next().value!);
    return true;
  };
}

export function showBrowserNotification(event: CompletionNotification, body: string, open: () => void) {
  if (browserNotificationState() !== 'enabled') return undefined;
  // Some browsers expose Notification but reject its constructor (for example mobile without a service worker).
  const notification = new Notification(event.title, { body, tag: event.threadId });
  notification.onclick = () => { notification.close(); window.focus(); open(); };
  return notification;
}

export function unreadCompletionTitle() {
  let count = 0;
  let original: string | undefined;
  let lastTitle: string | undefined;
  const clear = () => {
    if (original !== undefined && document.title === lastTitle) document.title = original;
    count = 0; original = undefined; lastTitle = undefined;
  };
  return {
    add() {
      if (document.visibilityState !== 'hidden') return;
      if (original === undefined || document.title !== lastTitle) original = document.title;
      lastTitle = `[${++count}] ${original}`;
      document.title = lastTitle;
    },
    clear,
  };
}
