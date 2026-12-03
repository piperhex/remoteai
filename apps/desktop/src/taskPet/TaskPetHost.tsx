import { lazy, Suspense, useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { emitTo, listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { localTaskItems } from '../../../../shared/companionPet/taskItems';
import { getCompanionPetSize, getCompanionPetUsageEnabled, setCompanionPetEnabled }
  from '../../../../shared/companionPet/preferences';
import { getGuiController } from '../pages/codexGui/session';
import { guiSidebar } from '../pages/codexGui/sidebarBridge';
import { remoteReplies, remoteSnapshot, subscribeRemote } from './remoteSources';
import { newestReply } from '../../../../shared/companionPet/reply';
import { usePetReply } from '../../../../shared/companionPet/usePetReply';
import { desktopPetReplies } from './replySource';
import { scopedTasks, type PetTarget, type PetWindowState } from './targets';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import { translate } from '../i18n';

const BrowserPet = lazy(() => import('./BrowserPet'));

export interface TaskPetHostProps {
  language: PetWindowState['language'];
  onOpen: (target: PetTarget) => void;
  onError: () => void;
}

let windowChange = Promise.resolve();
function setOpen(open: boolean) {
  const next = windowChange.then(() => invoke<void>('set_task_pet_open', {
    open, size: getCompanionPetSize(), usage: getCompanionPetUsageEnabled(),
  }));
  windowChange = next.catch(() => {});
  return next;
}

export default function TaskPetHost({ language, onOpen, onError }: TaskPetHostProps) {
  const controller = getGuiController();
  const local = useSyncExternalStore(controller.subscribe, controller.getSnapshot);
  const sidebar = useSyncExternalStore(guiSidebar.subscribe, guiSidebar.snapshot);
  const remote = useSyncExternalStore(subscribeRemote, remoteSnapshot);
  const tasks = useMemo(() => [...scopedTasks(localTaskItems(local, sidebar)), ...remote], [local, sidebar, remote]);
  const items = tasks.map(({ item, deviceName }) => deviceName ? { ...item,
    title: translate(language, 'companionPet.taskOnDevice', { title: item.title, device: deviceName }) } : item);
  const candidate = newestReply(items);
  const target = tasks.find(entry => entry.item.id === candidate?.id)?.target;
  const localSource = local.connection === 'ready' && !local.modelCatalogLoading ? desktopPetReplies : undefined;
  const source = target?.deviceId ? remoteReplies(target.accountScope, target.deviceId) : localSource;
  const { reply, send } = usePetReply(candidate, target?.threadId, source);
  const payload = { items, language, reply } satisfies PetWindowState;
  const latest = useRef({ tasks, payload, onOpen, onError, send });
  latest.current = { tasks, payload, onOpen, onError, send };
  const ready = useRef(false);
  const signature = JSON.stringify(payload);
  useEffect(() => {
    if (ready.current) void emitTo('task-pet', 'task-pet-state', latest.current.payload).catch(console.error);
  }, [signature]);
  useEffect(() => {
    if (!isDesktopApp) return;
    let alive = true;
    let opened = false;
    const stops: UnlistenFn[] = [];
    async function start() {
      const add = async (promise: Promise<UnlistenFn>) => {
        const stop = await promise;
        if (alive) stops.push(stop); else stop();
      };
      await add(listen('task-pet-ready', () => {
        if (!alive) return;
        ready.current = true;
        void emitTo('task-pet', 'task-pet-state', latest.current.payload).catch(console.error);
      }));
      if (!alive) return;
      await add(listen<string>('task-pet-send-reply', ({ payload }) => {
        if (alive) void latest.current.send(payload);
      }));
      if (!alive) return;
      await add(listen<{ id: string }>('task-pet-open-task', ({ payload }) => {
        const task = latest.current.tasks.find(entry => entry.item.id === payload.id);
        if (alive && task) latest.current.onOpen(task.target);
      }));
      if (!alive) return;
      await add(listen('task-pet-dismiss', () => {
        if (alive && !setCompanionPetEnabled(false)) latest.current.onError();
      }));
      if (!alive) return;
      opened = true;
      await setOpen(true);
      // A surviving pet window may have announced readiness before the main WebView reloaded.
      if (alive) {
        ready.current = true;
        await emitTo('task-pet', 'task-pet-state', latest.current.payload);
      }
    }
    void start().catch(() => {
      if (alive) { latest.current.onError(); setCompanionPetEnabled(false); }
    });
    return () => {
      alive = false;
      ready.current = false;
      stops.forEach(stop => stop());
      if (opened) void setOpen(false).catch(() => latest.current.onError());
    };
  }, []);
  if (isDesktopApp) return null;
  return <Suspense fallback={null}><BrowserPet {...payload} onReply={send}
    onOpen={item => { const task = tasks.find(entry => entry.item.id === item.id); if (task) onOpen(task.target); }} />
  </Suspense>;
}
