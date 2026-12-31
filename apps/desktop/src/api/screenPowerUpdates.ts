import { observeHostedConnection } from '../../../../shared/conversation/webEvents';
import { randomUUID } from '../../../../shared/crypto/randomUUID';
import { invoke, isHostedWebApp } from '../../../../shared/platform/localBackend';
import { subscribeClientUpdate } from '../../../../shared/realtime/topicStore';
import type { ScreenPowerReading } from '../../../../shared/remote-desktop/screenControl';
import { registerScreenPowerUpdates } from '../../../../shared/remote-desktop/screenPowerUpdates';

export function registerDesktopScreenPower() {
  return registerScreenPowerUpdates((deviceId, receive, fallback) => {
    const watchId = randomUUID();
    let current: string | undefined;
    let stopped = false;
    let watching = Promise.resolve();
    const unlisten = subscribeClientUpdate('screen-power', data => {
      const status = data as { deviceId: string; reading: ScreenPowerReading };
      if (status?.deviceId === deviceId) receive(status.reading);
    });
    const watch = (connectionId?: string) => {
      current = connectionId;
      if (isHostedWebApp && !connectionId) return;
      watching = invoke('set_cloud_screen_power_watch', { deviceId, watchId, connectionId })
        .catch(() => { if (!stopped && current === connectionId) fallback(); });
    };
    const stop = isHostedWebApp ? observeHostedConnection(watch) : undefined;
    if (!isHostedWebApp) watch();
    return () => {
      stopped = true;
      unlisten();
      stop?.();
      if (isHostedWebApp && !current) return;
      // Do not let an immediate close overtake registration on the IPC worker.
      void watching.then(() => invoke('set_cloud_screen_power_watch', {
        deviceId: null, watchId, connectionId: current,
      })).catch(() => { /* Closing the hosted connection also releases its watches. */ });
    };
  });
}
