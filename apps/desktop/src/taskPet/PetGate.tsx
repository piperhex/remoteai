import { lazy, Suspense, useEffect, useRef, type ComponentProps } from 'react';
import { listen } from '@tauri-apps/api/event';
import { toggleCompanionPet, useCompanionPetEnabled } from '../../../../shared/companionPet/preferences';
import { useBrowserPetShortcut } from '../../../../shared/companionPet/browserShortcut';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import type { TaskPetHostProps } from './TaskPetHost';

const TaskPetHost = lazy(() => import('./TaskPetHost'));
const RemoteTasks = lazy(() => import('./remoteSources'));

export function PetGate(props: TaskPetHostProps) {
  const enabled = useCompanionPetEnabled();
  const onError = useRef(props.onError);
  onError.current = props.onError;
  useBrowserPetShortcut(!isDesktopApp);
  useEffect(() => {
    if (!isDesktopApp) return;
    let active = true;
    const stop = listen('task-pet-toggle-visibility', () => {
      if (active && !toggleCompanionPet()) onError.current();
    }, { target: 'main' });
    void stop.catch(console.error);
    return () => { active = false; void stop.then(unlisten => unlisten()).catch(console.error); };
  }, []);
  return enabled ? <Suspense fallback={null}><TaskPetHost {...props} /></Suspense> : null;
}

export function RemotePetGate(props: ComponentProps<typeof RemoteTasks>) {
  const enabled = useCompanionPetEnabled();
  return enabled ? <Suspense fallback={null}><RemoteTasks {...props} /></Suspense> : null;
}
