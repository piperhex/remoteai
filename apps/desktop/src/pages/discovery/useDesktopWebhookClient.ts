import { useEffect, useMemo } from 'react';
import { emitTo, listen } from '@tauri-apps/api/event';
import { hasLocalBackend, isDesktopApp, invoke } from '../../../../../shared/platform/localBackend';
import { listenGuiEvent } from '../../../../../shared/conversation/backendEvents';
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

export function subscribeWebhookEvents() {
  if (!hasLocalBackend) return;
  const changed = () => notifyWebhook('webhook-changed');
  const stopMessages = listenGuiEvent('webhook-message', () => notifyWebhook('webhook-message'));
  const stopChanges = listenGuiEvent('webhook-changed', changed, { restored: changed });
  // Only the native window owns the saved project catalog. Hosted views receive inbox updates only.
  let stopped = false;
  const projects = isDesktopApp && listen<string>('webhook-projects', ({ payload: id }) => {
    if (stopped || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) return;
    void emitTo({ kind: 'App' }, `webhook-projects-${id}`, webhookProjects()).catch(console.error);
  });
  return () => {
    stopped = true;
    stopMessages();
    stopChanges();
    if (projects) void projects.then(stop => stop()).catch(() => undefined);
  };
}

export function useDesktopWebhookClient(identity: GuiCloudIdentity | null) {
  useEffect(subscribeWebhookEvents, []);
  const baseUrl = identity?.baseUrl;
  const userId = identity?.userId;
  return useMemo(() => {
    if (!baseUrl || !userId) return;
    return webhookClient(baseUrl, request =>
      invoke('cloud_webhooks', { identity: { baseUrl, userId }, request: request ?? null }));
  }, [baseUrl, userId]);
}
