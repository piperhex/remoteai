import * as backend from '../../../shared/platform/localBackend';

const version = new URLSearchParams(location.search).get('installedChatGpt');
export const isDesktopApp = backend.isDesktopApp || Boolean(version);

export async function invoke<T>(command: string) {
  if (command === 'installed_chatgpt_package' && version) return { version, arch: 'x64' };
  return backend.invoke<T>(command);
}
