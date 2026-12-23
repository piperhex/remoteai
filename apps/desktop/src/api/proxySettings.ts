import type { ProxyToggleApi } from "../../../../shared/remote-chat/guiSettings";
import { hasLocalBackend, invoke } from "./backend";

function toggle(command: "proxy_websockets" | "proxy_image_reuse", key: string, initial: boolean): ProxyToggleApi {
  return {
    async read(scope) {
      if (hasLocalBackend) return invoke<boolean>(command, { scope });
      const value = localStorage.getItem(`codex-switch:${key}:${scope}`);
      return value === null ? initial : value === "true";
    },
    async write(scope, enabled) {
      if (hasLocalBackend) return invoke<boolean>(`set_${command}`, { scope, enabled });
      localStorage.setItem(`codex-switch:${key}:${scope}`, String(enabled));
      return enabled;
    },
  };
}

export const proxySettings = {
  webSockets: toggle("proxy_websockets", "websockets", false),
  imageReuse: toggle("proxy_image_reuse", "image-reuse", true),
};
