import { useEffect, useMemo } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { isDesktopApp, invoke } from '../../../../../shared/platform/localBackend';
import { readProjects } from '../../../../../shared/conversation/projectCatalog';
import type { GuiCloudIdentity } from '../../../../../shared/conversation/remote/types';
import { webhookClient } from '../../../../../shared/webhooks/protocol';
import { notifyWebhook } from '../../../../../shared/webhooks/WebhookAlerts';
import { initialState } from '../codexGui/preferences';

export function webhookProjects() {
  const { projects, pinnedProjects, projectOverrides, grouping } = initialState();
  const paths = [...pinnedProjects, ...projects, ...Object.keys(grouping.projects)];
  return {
    projects: [...readProjects().map(({ name, path }) => ({ name, cwd: path })),
      ...paths.map(cwd => ({ name: '', cwd }))],
    projectOverrides,
  };
}

function useWebhookEvents() {
  useEffect(() => {
    if (!isDesktopApp) return;
    let stopped = false;
    const listeners = [
      listen('webhook-message', () => { if (!stopped) notifyWebhook('webhook-message'); }),
      listen('webhook-changed', () => { if (!stopped) notifyWebhook('webhook-changed'); }),
      listen<string>('webhook-projects', ({ payload: id }) => {
        if (stopped || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return;
        // Reply only to the originating app request. The desktop browser owns the saved project catalog.
        void emitTo({ kind: 'App' }, `webhook-projects-${id}`, webhookProjects()).catch(console.error);
      }),
    ];
    return () => {
      stopped = true;
      for (const listener of listeners) void listener.then(stop => stop()).catch(() => undefined);
    };
  }, []);
}

export function useDesktopWebhookClient(identity: GuiCloudIdentity | null) {
  useWebhookEvents();
  const baseUrl = identity?.baseUrl;
  const userId = identity?.userId;
  return useMemo(() => {
    if (!baseUrl || !userId) return;
    return webhookClient(baseUrl, request =>
      invoke('cloud_webhooks', { identity: { baseUrl, userId }, request: request ?? null }));
  }, [baseUrl, userId]);
}
