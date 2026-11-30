import { useEffect, useState } from 'react';
import { Button, notification, Space, Typography } from 'antd';
import { isHostedWebApp } from '../../../../../shared/platform/localBackend';
import { subscribeHostedBackendEvent } from '../../../../../shared/conversation/backendEvents';
import { uiText } from '../../../../../shared/localization/uiText';
import { useGuiLanguage } from '../../../../../shared/localization/useGuiLanguage';
import {
  BROWSER_NOTIFICATION_CHANGE, browserNotificationState, completionHistory,
  disableBrowserNotifications, enableBrowserNotifications,
  markBrowserNotificationUnavailable, openHostedNotification, showBrowserNotification, unreadCompletionTitle,
  type BrowserNotificationState, type CompletionNotification,
} from './hostedNotifications';

const MAX_VISIBLE_NOTIFICATIONS = 3;

function BrowserNotificationChoice() {
  useGuiLanguage();
  const [state, setState] = useState<BrowserNotificationState>(browserNotificationState);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const refresh = () => setState(browserNotificationState());
    window.addEventListener('focus', refresh);
    window.addEventListener('storage', refresh);
    window.addEventListener(BROWSER_NOTIFICATION_CHANGE, refresh);
    return () => {
      window.removeEventListener('focus', refresh); window.removeEventListener('storage', refresh);
      window.removeEventListener(BROWSER_NOTIFICATION_CHANGE, refresh);
    };
  }, []);
  if (state === 'ready' || state === 'enabled') return <Button size="small" type="text" loading={busy}
    onClick={async () => {
      if (state === 'enabled') { disableBrowserNotifications(); setState(browserNotificationState()); return; }
      setBusy(true);
      try { setState(await enableBrowserNotifications()); } finally { setBusy(false); }
    }}>{uiText(state === 'enabled' ? 'client.hostedNotifications.inPage' : 'client.hostedNotifications.enable')}</Button>;
  const key = state === 'insecure' ? 'client.hostedNotifications.httpsRequired'
    : state === 'denied' ? 'client.hostedNotifications.denied' : 'client.hostedNotifications.unavailable';
  return <Typography.Text type="secondary">{uiText(key)}</Typography.Text>;
}

/** Hosted pages use the authenticated current-client event stream; no browser push service is involved. */
export function HostedNotificationCenter() {
  const [notice, holder] = notification.useNotification({ maxCount: MAX_VISIBLE_NOTIFICATIONS });
  useGuiLanguage();
  useEffect(() => {
    if (!isHostedWebApp) return;
    const accept = completionHistory();
    const title = unreadCompletionTitle();
    const system = new Map<string, Notification>();
    const clear = () => { if (document.visibilityState === 'visible') title.clear(); };
    const stop = subscribeHostedBackendEvent<CompletionNotification>('codex-gui-completion', event => {
      if (!accept(event)) return;
      const open = () => {
        title.clear(); notice.destroy(event.threadId);
        system.get(event.threadId)?.close(); system.delete(event.threadId);
        openHostedNotification(event);
      };
      title.add();
      notice.info({ key: event.threadId, message: event.title, duration: 0,
        style: { width: 400, maxWidth: 'calc(100vw - 32px)', overflowWrap: 'anywhere' },
        description: <Space direction="vertical" size="small">
          <span>{uiText('client.hostedNotifications.completed')}</span>
          <Button type="primary" size="small" onClick={open}>{uiText('client.taskRecovery.openThread')}</Button>
          <BrowserNotificationChoice />
        </Space>,
      });
      if (document.visibilityState !== 'hidden') return;
      try {
        system.get(event.threadId)?.close();
        const shown = showBrowserNotification(event, uiText('client.hostedNotifications.completed'), open);
        if (shown) {
          system.set(event.threadId, shown);
          shown.onerror = markBrowserNotificationUnavailable;
          shown.onclose = () => { if (system.get(event.threadId) === shown) system.delete(event.threadId); };
          if (system.size > MAX_VISIBLE_NOTIFICATIONS) {
            const oldest = system.keys().next().value!; system.get(oldest)?.close(); system.delete(oldest);
          }
        }
      } catch { markBrowserNotificationUnavailable(); }
    });
    document.addEventListener('visibilitychange', clear);
    return () => {
      stop(); title.clear(); notice.destroy(); system.forEach(item => item.close());
      document.removeEventListener('visibilitychange', clear);
    };
  }, [notice]);
  return holder;
}
