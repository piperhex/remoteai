import { useEffect } from 'react';
import type { InboxUnread } from '../../../../shared/mailbox/inboxUnread';
import { startDesktopClientUpdates } from '../api/clientUpdates';
import { registerDesktopScreenPower } from '../api/screenPowerUpdates';
import { hasLocalBackend } from '../../../../shared/platform/localBackend';
import type { CloudAuthState } from '../types';

export function useCloudUpdates(state: CloudAuthState, inbox: InboxUnread | undefined,
  reloadIdentity: () => Promise<unknown>) {
  const baseUrl = state.baseUrl?.trim().replace(/\/+$/, '') ?? '';
  const userId = state.authenticated ? state.userId ?? null : null;
  useEffect(() => startDesktopClientUpdates({ baseUrl, userId }, inbox, reloadIdentity),
    [baseUrl, userId, inbox, reloadIdentity]);
  useEffect(() => {
    if (hasLocalBackend && userId) return registerDesktopScreenPower();
  }, [baseUrl, userId]);
}
