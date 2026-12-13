import { useMemo } from 'react';
import { invoke } from '../../../../../shared/platform/localBackend';
import { useBrowserLibrary } from '../../../../../shared/mind-map/useBrowserMap';
import type { MapReply, MapSync } from '../../../../../shared/mind-map/model';
import type { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import type { CloudAuthState } from '../../types';

export function useDesktopMap(auth: CloudAuthState, peers: LoungeAttachmentManager) {
  const { baseUrl, userId, authenticated } = auth;
  const sync = useMemo<MapSync | undefined>(() => {
    if (!authenticated || !baseUrl || !userId) return;
    const identity = { baseUrl, userId };
    return {
      loadLimits: () => invoke<unknown>('cloud_mind_map_limits', { identity }),
      listFiles: () => invoke<unknown>('cloud_mind_map_files', { identity }),
      exchange: request => invoke<MapReply>('cloud_mind_map', { identity, request }),
    };
  }, [baseUrl, userId, authenticated]);
  return useBrowserLibrary(sync ? JSON.stringify([baseUrl, userId]) : 'local', peers, sync, 'Desktop');
}
