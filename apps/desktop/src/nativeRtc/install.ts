import { hasLocalBackend } from '../../../../shared/platform/localBackend';
import { setNativeDesktopRuntime } from '../../../../shared/remote-desktop/runtime';
import { createNativeRtcConnection } from './connection';
import { nativeVideoCodecs } from './videoCodec';

if (hasLocalBackend) setNativeDesktopRuntime({
  createPeer: configuration => createNativeRtcConnection(configuration, true), videoCodecs: nativeVideoCodecs,
});
if (import.meta.hot) import.meta.hot.dispose(() => setNativeDesktopRuntime(undefined));
