import { emit } from '@tauri-apps/api/event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { createGuiToolsClient } from '../../../shared/remote-chat/guiTools';

type ToolRequest = Record<string, unknown>;

export async function gitFixtureClient(mode: string, request: (input: ToolRequest) => Promise<unknown>) {
  mockIPC(async (command, args) => {
    if (command === 'codex_gui_git_tool' && args && 'request' in args) {
      return request(args.request as ToolRequest);
    }
    if (command === 'set_gui_tool_watch' && args && 'input' in args && args.input) {
      // Local panels receive their first snapshot from the subscription, including after a write.
      const data = await guiToolRequest(args.input as ToolRequest);
      await emit('gui-tool-updated', { watchId: args.watchId, data });
    }
  }, { shouldMockEvents: true });

  // The backend detects the desktop bridge at module initialization.
  const { guiToolRequest } = await import('../src/remoteChat/guiTools');
  if (mode === 'local') return (await import('../src/pages/codexGui/localGitClient')).localGitClient;
  return createGuiToolsClient(<T>(body: object) => guiToolRequest(body as ToolRequest) as Promise<T>).git;
}
