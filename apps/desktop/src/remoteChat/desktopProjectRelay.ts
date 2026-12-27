import { ProjectRelay } from './projectRelay';

/** Desktop hosts own the native connection factory. Shared Web fixtures only need request validation. */
export function desktopProjectRelay() {
  return new ProjectRelay(async () => {
    const { desktopChatConnection } = await import('../pages/codexGui/remote/desktopChatConnection');
    return (identity, deviceId, events) => desktopChatConnection(identity, deviceId, events, 'tools');
  });
}
