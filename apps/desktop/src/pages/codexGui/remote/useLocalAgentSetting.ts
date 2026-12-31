import { useEffect, useState } from 'react';
import { invoke } from '../../../api/backend';
import { hasLocalBackend } from '../../../../../../shared/platform/localBackend';

const listeners = new Set<(enabled: boolean) => void>();
let revision = 0;

/** This always targets the initiating computer, including when its remote workspace is visible. */
export async function saveLocalAgentSetting(enabled: boolean) {
  const saved = await invoke<boolean>('agent_hub_local_agents', { enabled });
  if (saved !== enabled) throw new Error('client.messageQueue.saveError');
  revision++;
  for (const update of listeners) update(saved);
}

export function useLocalAgentSetting() {
  const [enabled, setEnabled] = useState<boolean>();
  useEffect(() => {
    if (!hasLocalBackend) return;
    let active = true;
    let pending = false;
    const read = async () => {
      if (pending || !active) return;
      pending = true;
      const started = revision;
      try {
        const value = await invoke<boolean>('agent_hub_local_agents');
        if (active && revision === started) setEnabled(value === true);
      } catch {
        // A transient read failure must never move an open remote conversation onto this computer.
        if (active && revision === started) setEnabled(previous => previous ?? false);
      } finally { pending = false; }
    };
    listeners.add(setEnabled);
    void read();
    window.addEventListener('focus', read);
    return () => {
      active = false;
      listeners.delete(setEnabled);
      window.removeEventListener('focus', read);
    };
  }, []);
  return enabled;
}
