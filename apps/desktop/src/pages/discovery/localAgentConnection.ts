import { guiApi } from '../../../../../shared/conversation/api';
import type { GuiEvent } from '../../../../../shared/conversation/types';
import { randomUUID } from '../../../../../shared/crypto/randomUUID';
import type { ConnectionEvents } from '../../../../../shared/remote-chat/client/connection';
import { COMPOSER_EVENT } from '../../../../../shared/remote-chat/composer';
import { QUEUE_EVENT } from '../../../../../shared/remote-chat/queue';
import type { RpcRequest } from '../../../../../shared/remote-chat/protocol';
import { CONNECTION_ERRORS } from '../../../../../shared/remote-chat/connectionErrors';
import { acknowledgedMessages } from '../../remoteChat/acknowledgedMessages';
import { ChatOperations } from '../../remoteChat/operations';
import { desktopProjectRelay } from '../../remoteChat/desktopProjectRelay';
import { remoteQueue } from '../../remoteChat/queue';
import { guiComposer } from '../codexGui/composerBridge';
import { retainGuiSession } from '../codexGui/session';

/** Only an explicit project selection needs a peer connection for the project tools. */
export function localProjectConnection(events: ConnectionEvents) {
  return localAgentConnection(events, true);
}

/** Use the same local Agent Hub queue and permissions, with a separate view and no network transport. */
export function localAgentConnection(events: ConnectionEvents, remoteProjects = false) {
  let current: { operations: ChatOperations; owner: string; dispose: () => void } | undefined;
  return {
    start() {
      if (current) return;
      const owner = randomUUID();
      const operations = new ChatOperations(undefined, remoteProjects ? desktopProjectRelay() : undefined);
      const receive = (event: GuiEvent) => {
        if (current?.owner !== owner) return;
        const visible = operations.views.event(owner, operations.prepareEvent(event));
        if (visible) events.event(visible);
      };
      const cleanup = [
        retainGuiSession(),
        acknowledgedMessages.subscribe(receive),
        remoteQueue.subscribe(params => events.event({ method: QUEUE_EVENT, params })),
        guiComposer.subscribe(params => events.event({ method: COMPOSER_EVENT, params })),
      ];
      current = { operations, owner, dispose() {
        for (const release of cleanup.reverse()) release();
        operations.release();
      } };
      void guiApi.subscribe(receive, true).then(stop => {
        if (current?.owner !== owner) { stop(); return; }
        cleanup.push(stop);
        events.mode('direct');
        events.ready();
      }).catch(() => {
        if (current?.owner === owner) events.error(CONNECTION_ERRORS.interrupted);
      });
    },
    stop() {
      const session = current;
      current = undefined;
      session?.dispose();
    },
    async request<T>(method: RpcRequest['method'], body?: unknown): Promise<T> {
      if (!current) throw new Error(CONNECTION_ERRORS.interrupted);
      const { operations, owner } = current;
      const result = await operations.execute({ kind: 'request', id: randomUUID(), method, body }, 'direct', owner);
      if (result.error) throw new Error(result.error);
      return result.data as T;
    },
  };
}
