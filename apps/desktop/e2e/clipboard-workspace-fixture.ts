import { useSyncExternalStore } from 'react';
import { ChatController } from '../../../shared/remote-chat/client/controller';
import { basicChatHandshake } from '../../../shared/remote-chat/testing/handshake';
import { createCliGuiFixture, sidebarCodexThread, cliGitStatus } from './cli-gui-fixture';
import { testModels } from '../../../shared/conversation/testing/models';
import { demoHistoryDelta, type DemoHistoryRequest } from './demo-history';

const fixture = createCliGuiFixture();
const controller = new ChatController(events => ({
  start() { events.mode('relay'); events.ready(); },
  stop() {},
  request: async <T,>(method: string, input?: unknown): Promise<T> => {
    const request = input as DemoHistoryRequest | undefined;
    if (method === 'connect') return basicChatHandshake as T;
    if (request?.operation === 'list') return { data: [sidebarCodexThread], nextCursor: null } as T;
    if (request?.operation === 'read' || request?.operation === 'resume') return { thread: sidebarCodexThread } as T;
    if (request?.operation === 'models') return { data: testModels } as T;
    if (request?.operation === 'queueRead') return { revision: 0, threads: {} } as T;
    if (request?.operation === 'syncHistory') return demoHistoryDelta(sidebarCodexThread, request) as T;
    return { data: [], nextCursor: null } as T;
  },
}));
Object.assign(controller.guiAccounts, fixture.accounts);
Object.assign(controller.cliGui, fixture.transport);
controller.guiTools.status = async () => ({ version: '0.172.0', installing: false, progress: null, error: '' });
controller.guiTools.terminal.list = async () => [];
controller.guiTools.workspace = async request => cliGitStatus(request.cwd);
controller.start();
await controller.select(sidebarCodexThread);

// Replace only the remote service connection; render the production workspace and paste handlers.
export function useRemoteGui() {
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot);
  return { controller, state, foreground: true };
}
