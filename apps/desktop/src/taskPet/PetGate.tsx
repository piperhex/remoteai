import { lazy, Suspense, type ComponentProps } from 'react';
import { useCompanionPetEnabled } from '../../../../shared/companionPet/preferences';
import type { TaskPetHostProps } from './TaskPetHost';

const TaskPetHost = lazy(() => import('./TaskPetHost'));
const RemoteTasks = lazy(() => import('./remoteSources'));

export function PetGate(props: TaskPetHostProps) {
  const enabled = useCompanionPetEnabled();
  return enabled ? <Suspense fallback={null}><TaskPetHost {...props} /></Suspense> : null;
}

export function RemotePetGate(props: ComponentProps<typeof RemoteTasks>) {
  const enabled = useCompanionPetEnabled();
  return enabled ? <Suspense fallback={null}><RemoteTasks {...props} /></Suspense> : null;
}
