import { invoke } from '@tauri-apps/api/core';
import type { GuiDeviceDirectory } from '../../../../shared/conversation/remote/types';
import { tabletOperations, type TabletCommand } from '../../../../shared/remote-desktop/tablet';
import { desktopChatConnection } from '../pages/codexGui/remote/desktopChatConnection';
import { TabletController } from './tabletController';

export const tabletHost = new TabletController({
  directory: () => invoke<GuiDeviceDirectory>('codex_gui_devices'),
  connect: (identity, id, events) => desktopChatConnection(identity, id, events, 'tools'),
  async media<T>(request: object) {
    try { return await invoke<T>('tablet_display', { request }); }
    catch (error) {
      if (typeof error === 'string' && error.startsWith('client.tabletDisplay.')) throw new Error(error);
      throw new Error('client.tabletDisplay.unsupported');
    }
  },
});
export const localTablet = tabletOperations(<T>(request: TabletCommand) => tabletHost.request(request) as Promise<T>);
