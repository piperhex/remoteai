import type { LocalProxyLanApiKey, LocalProxyLanApiKeyInput } from "../types";
import { subscribeHostedInvalidation } from "../../../../shared/conversation/backendEvents";
import { copyText } from "../../../../shared/clipboard";
import { hasLocalBackend, isHostedWebApp, invoke } from "./backend";
import { previewCopyLocalProxyLanApiKey, previewDeleteLocalProxyLanApiKey,
  previewLocalProxyLanApiKeys, previewSaveLocalProxyLanApiKey } from "./localProxyLanKeysPreview";

export function subscribeToLocalProxyLanKeyChanges(onChange: () => void): () => void {
  if (!hasLocalBackend) return () => undefined;
  return subscribeHostedInvalidation("local-proxy-lan-keys-updated", onChange);
}

export async function loadLocalProxyLanApiKeys(): Promise<LocalProxyLanApiKey[]> {
  if (!hasLocalBackend) return previewLocalProxyLanApiKeys();
  return invoke<LocalProxyLanApiKey[]>("list_local_proxy_lan_api_keys");
}

export async function saveLocalProxyLanApiKey(key: LocalProxyLanApiKeyInput): Promise<LocalProxyLanApiKey[]> {
  if (!hasLocalBackend) return previewSaveLocalProxyLanApiKey(key);
  return invoke<LocalProxyLanApiKey[]>("save_local_proxy_lan_api_key", { key });
}

export async function deleteLocalProxyLanApiKey(id: string): Promise<LocalProxyLanApiKey[]> {
  if (!hasLocalBackend) return previewDeleteLocalProxyLanApiKey(id);
  return invoke<LocalProxyLanApiKey[]>("delete_local_proxy_lan_api_key", { id });
}

export async function copyLocalProxyLanApiKey(id: string): Promise<void> {
  if (!hasLocalBackend) return previewCopyLocalProxyLanApiKey(id);
  if (isHostedWebApp) {
    const secret = await invoke<string>("copy_local_proxy_lan_api_key", { id });
    return copyText(secret);
  }
  return invoke<void>("copy_local_proxy_lan_api_key", { id });
}
