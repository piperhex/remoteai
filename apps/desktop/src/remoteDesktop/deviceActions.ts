import { invoke } from '../../../../shared/platform/localBackend';
import type { GuiCloudIdentity } from '../../../../shared/conversation/remote/types';
import type { DesktopDeviceActions, DeviceAction } from '../../../../shared/remote-desktop/deviceActions';
import { parseScreenPower } from '../../../../shared/remote-desktop/screenControl';

export function desktopDeviceActions(identity: GuiCloudIdentity): DesktopDeviceActions {
  const run = async (deviceId: string, action: DeviceAction | 'screenStatus', signal: AbortSignal) => {
    signal.throwIfAborted();
    try {
      return await invoke<unknown>('cloud_device_action', { identity, deviceId, action }, { signal });
    } catch (error) {
      // Tauri rejects with the service's message key as a string.
      throw error instanceof Error ? error : new Error(String(error));
    }
  };
  return { read: async (id, signal) => parseScreenPower(await run(id, 'screenStatus', signal)), run };
}
