import { useMemo } from 'react';
import { invoke } from '../../../../../shared/platform/localBackend';
import { useBrowserMap } from '../../../../../shared/mind-map/useBrowserMap';
import type { MapReply, MapUpdate } from '../../../../../shared/mind-map/model';
import type { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import type { CloudAuthState } from '../../types';

export function useDesktopMap(auth: CloudAuthState, peers: LoungeAttachmentManager) {
  const { baseUrl, userId, authenticated } = auth;
  const exchange = useMemo(() => authenticated && baseUrl && userId
    ? (request: MapUpdate) => invoke<MapReply>('cloud_mind_map', { identity: { baseUrl, userId }, request })
    : undefined, [baseUrl, userId, authenticated]);
  return useBrowserMap(exchange ? JSON.stringify([baseUrl,userId]) : 'local', peers, exchange, 'Desktop');
}
