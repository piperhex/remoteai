import type { DirectPaths, P2pClient } from '../../../../shared/remote-chat/p2pSettings';
import { hasLocalBackend, invoke } from '../../../../shared/platform/localBackend';

export const localP2p: P2pClient = {
  read: () => invoke('agent_hub_p2p_settings'),
  mappings: () => invoke('agent_hub_p2p_mappings'),
  change: change => invoke('change_agent_hub_p2p', { change }),
};

export async function loadDesktopPaths(): Promise<DirectPaths | undefined> {
  if (!hasLocalBackend) return undefined;
  try {
    return await invoke<DirectPaths>('agent_hub_p2p_paths');
  } catch {
    // A missing file returns all enabled. An unreadable policy must never bypass an exclusion.
    return { webRtc: false, nativeTcp: false, easyTier: false, family: 'all', blockedTcp: [] };
  }
}
