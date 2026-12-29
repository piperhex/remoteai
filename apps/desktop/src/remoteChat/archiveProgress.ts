import type { ArchiveEvent } from '../../../../shared/remote-chat/archiveDownload';
import { observeLatest } from './observeLatest';
import { watchLocalGuiTool } from '../api/guiToolUpdates';

type Body = Record<string, unknown>;
type Frame = { data: ArchiveEvent } | { unavailable: true };
export type ProjectObserver = (input: Body, receive: (frame: ArchiveEvent) => void,
  unavailable: () => void) => () => void;

const identifier = (id: unknown) => {
  if (typeof id !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) {
    throw new Error('Invalid archive progress watch');
  }
  return id;
};

export function archiveRead(body: Body) {
  return { operation: 'guiArchiveProgress', transferId: identifier(body.transferId),
    preparationId: identifier(body.preparationId) };
}

/** The host never opens or claims a file on behalf of this subscription. A slow relay
 * holds at most one in-flight event and the newest pending progress value. */
export function observeArchive(body: Body, project: ProjectObserver | undefined,
  send: (params: Frame) => Promise<void>, stop: () => void) {
  return observeLatest<ArchiveEvent>((receive, unavailable) => body.operation === 'guiArchiveProgress'
    ? watchLocalGuiTool<ArchiveEvent>(body, receive, unavailable)
    : project?.(body, receive, unavailable), send, stop, data => Boolean(data.finished));
}
