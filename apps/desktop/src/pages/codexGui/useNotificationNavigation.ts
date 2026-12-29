import { useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { invoke, isDesktopApp, isHostedWebApp } from '../../../../../shared/platform/localBackend';
import { subscribeHostedNotificationNavigation } from './hostedNotifications';
import type { GuiController } from './controller';
import type { PetTarget } from '../../taskPet/targets';
import type { WebhookDraft } from '../../../../../shared/webhooks/reference';

export interface ThreadNavigation extends PetTarget { requestId: string; draft?: WebhookDraft }

/** Subscribe before draining the startup click so renderer startup cannot lose navigation. */
export function useNotificationNavigation(onOpen: () => void, petRequest?: ThreadNavigation) {
  const [target, setTarget] = useState<ThreadNavigation>();
  const open = useRef(onOpen);
  open.current = onOpen;
  useEffect(() => {
    if (petRequest) { setTarget(petRequest); open.current(); }
  }, [petRequest]);
  useEffect(() => {
    if (isHostedWebApp) return subscribeHostedNotificationNavigation(next => {
      setTarget(next); open.current();
    });
    if (!isDesktopApp) return;
    let cancelled = false;
    let reading = false;
    let readAgain = false;
    let stop: (() => void) | undefined;
    const read = async () => {
      if (cancelled) return;
      if (reading) { readAgain = true; return; }
      reading = true;
      try {
        do {
          readAgain = false;
          const next = await invoke<ThreadNavigation | null>('codex_gui_take_notification_navigation');
          if (!cancelled && next) { setTarget(next); open.current(); }
        } while (!cancelled && readAgain);
      } catch (error) { console.error('Could not open the conversation notification', error); }
      finally { reading = false; }
    };
    void listen('codex-gui-open-thread', () => void read()).then(unlisten => {
      if (cancelled) { unlisten(); return; }
      stop = unlisten;
      void read();
    }).catch(error => console.error('Could not listen for conversation notifications', error));
    return () => { cancelled = true; stop?.(); };
  }, []);
  return target;
}

/** Wait for the local workspace connection before opening a notification's conversation. */
export function useOpenNotifiedThread(options: {
  target?: ThreadNavigation; ready: boolean;
  newDraft?: (cwd: string) => void;
  controller: Pick<GuiController, 'filter' | 'select'>; showConversation: () => void;
}) {
  const handled = useRef<string>();
  const showConversation = useRef(options.showConversation);
  showConversation.current = options.showConversation;
  const { target, ready, controller, newDraft } = options;
  useEffect(() => {
    if (!ready || !target || handled.current === target.requestId) return;
    handled.current = target.requestId;
    showConversation.current();
    controller.filter('', false);
    if (target.draft && !target.threadId) newDraft?.(target.draft.cwd);
    else void controller.select(target.threadId);
  }, [target, ready, controller, newDraft]);
}
