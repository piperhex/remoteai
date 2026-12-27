import { useEffect, useRef } from 'react';
import { Button, notification } from 'antd';
import { Webhook } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { isDesktopApp } from '../../../../../shared/platform/localBackend';
import { t } from '../../../../../shared/localization/browserClient';
import { INBOX_CHANGED } from '../../../../../shared/webhooks/useWebhooks';

/** Refresh open inboxes without exposing the review or changing the user's active conversation. */
export function WebhookAlerts({ openLocal, active }: { openLocal: (device: string) => void; active: boolean }) {
  const latest = useRef({ openLocal, active });
  latest.current = { openLocal, active };
  const [api, holder] = notification.useNotification({ maxCount: 1 });
  useEffect(() => { if (active) api.destroy('webhook-inbox'); }, [active, api]);
  useEffect(() => {
    if (!isDesktopApp) return;
    const key = 'webhook-inbox';
    let stopped = false;
    const listener = listen<string>('webhook-message', ({ payload }) => {
      if (stopped) return;
      window.dispatchEvent(new Event(INBOX_CHANGED));
      if (latest.current.active) return;
      api.open({ key, icon: <Webhook size="1em" />, message: t('client.webhooks.received'),
        placement: 'bottomRight', style: { maxWidth: 400 }, pauseOnHover: true,
        actions: <Button type="primary" onClick={() => { api.destroy(key); latest.current.openLocal(payload); }}>
          {t('client.webhooks.openInbox')}
        </Button> });
    });
    return () => { stopped = true; void listener.then(stop => stop()).catch(() => undefined); };
  }, [api]);
  return holder;
}
