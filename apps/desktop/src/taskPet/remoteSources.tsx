import { useEffect } from 'react';
import { connectedPetTasks } from '../../../../shared/companionPet/taskItems';
import type { ChatState } from '../../../../shared/remote-chat/client/types';
import type { PetReplySource } from '../../../../shared/companionPet/reply';
import type { GuiCloudIdentity, GuiComputer } from '../../../../shared/conversation/remote/types';
import { accountScopeOf, scopedTasks, type ScopedTask } from './targets';

const sources = new Map<string, ScopedTask[]>();
const replySources = new Map<string, PetReplySource>();
export const remoteReplies = (account?: string, device?: string) => replySources.get(JSON.stringify([account, device]));
const listeners = new Set<() => void>();
let snapshot: ScopedTask[] = [];
export const remoteSnapshot = () => snapshot;
export function subscribeRemote(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function publish(key: string, tasks: ScopedTask[]) {
  if (JSON.stringify(sources.get(key) ?? []) === JSON.stringify(tasks)) return;
  if (tasks.length) sources.set(key, tasks);
  else sources.delete(key);
  snapshot = [...sources.values()].flat();
  listeners.forEach(listener => listener());
}

export default function RemoteTasks({ identity, device, state, controller }: {
  identity: GuiCloudIdentity; device: GuiComputer; state: ChatState; controller: PetReplySource;
}) {
  const accountScope = accountScopeOf(identity);
  const { deviceId, name } = device;
  const key = JSON.stringify([accountScope, deviceId]);
  useEffect(() => {
    replySources.set(key, controller);
    return () => { replySources.delete(key); };
  }, [key, controller]);
  useEffect(() => {
    publish(key, scopedTasks(connectedPetTasks(controller, state), { deviceId, accountScope, name }));
  }, [key, accountScope, deviceId, name, state, controller]);
  useEffect(() => () => publish(key, []), [key]);
  return null;
}
