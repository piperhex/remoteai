import { useMemo } from 'react';
import { invoke } from '../../../../../shared/platform/localBackend';
import { useBrowserNotes } from '../../../../../shared/notes/useBrowserNotes';
import type { NoteDirectory, NoteOptions } from '../../../../../shared/notes/model';
import type { CloudAuthState } from '../../types';

export function useDesktopNotes(auth: CloudAuthState, peers: NoteOptions['peers']) {
  const { baseUrl, userId, authenticated } = auth;
  const directory = useMemo<NoteDirectory | undefined>(() => {
    if (!authenticated || !baseUrl || !userId) return;
    const identity = { baseUrl, userId };
    const request = (request: object) => invoke<unknown>('cloud_note_directory', { identity, request });
    return {
      list: () => request({ operation: 'list' }),
      put: (id, change) => request({ operation: 'put', id, change }),
    };
  }, [baseUrl, userId, authenticated]);
  return useBrowserNotes(directory ? JSON.stringify([baseUrl, userId]) : 'local', peers, directory);
}
