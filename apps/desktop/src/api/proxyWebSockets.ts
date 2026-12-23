import type { ProxyWebSocketApi } from "../../../../shared/remote-chat/guiSettings";
import { hasLocalBackend, invoke } from "./backend";

export const proxyWebSockets: ProxyWebSocketApi = {
  async read(scope) {
    if (hasLocalBackend) return invoke<boolean>("proxy_websockets", { scope });
    return localStorage.getItem(`codex-switch:websockets:${scope}`) === "true";
  },
  async write(scope, enabled) {
    if (hasLocalBackend) return invoke<boolean>("set_proxy_websockets", { scope, enabled });
    localStorage.setItem(`codex-switch:websockets:${scope}`, String(enabled));
    return enabled;
  },
};
