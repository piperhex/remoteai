import { useMemo } from 'react';
import { invoke } from '../../../../../shared/platform/localBackend';
import { useBrowserBoards } from '../../../../../shared/boards/useBrowserBoards';
import type { BoardOptions } from '../../../../../shared/boards/library';
import { useBrowserNotes } from '../../../../../shared/notes/useBrowserNotes';
import type { NoteDirectory, NoteOptions } from '../../../../../shared/notes/model';
import type { CloudAuthState } from '../../types';

function useDirectory(auth: CloudAuthState, command: 'cloud_note_directory' | 'cloud_board_directory') {
  const { baseUrl, userId, authenticated } = auth;
  return useMemo<NoteDirectory | undefined>(() => {
    if (!authenticated || !baseUrl || !userId) return;
    const identity = { baseUrl, userId };
    const request = (request: object) => invoke<unknown>(command, { identity, request });
    return {
      list: () => request({ operation: 'list' }),
      put: (id, change) => request({ operation: 'put', id, change }),
      putTree: command === 'cloud_note_directory' ? tree => request({ operation: 'putTree', tree }) : undefined,
    };
  }, [baseUrl, userId, authenticated, command]);
}

export function useDesktopLibraries(auth: CloudAuthState, peers: NoteOptions['peers'] & BoardOptions['peers']) {
  const notes = useDirectory(auth, 'cloud_note_directory');
  const boards = useDirectory(auth, 'cloud_board_directory');
  const scope = notes ? JSON.stringify([auth.baseUrl, auth.userId]) : 'local';
  return { notes: useBrowserNotes(scope, peers, notes), boards: useBrowserBoards(scope, peers, boards) };
}
