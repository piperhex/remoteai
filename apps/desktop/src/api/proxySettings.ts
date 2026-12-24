import { DEFAULT_WEBSOCKET_IDLE_MINUTES, validWebSocketIdleMinutes,
  type ProxyToggleApi, type SettingsStore } from "../../../../shared/remote-chat/guiSettings";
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

const webSockets = toggle("proxy_websockets", "websockets", true);
const idleKey = "codex-switch:websocket-idle-minutes:agentHub";

export const proxySettings = {
  webSockets,
  webSocketIdleMinutes: {
    async read() {
      if (hasLocalBackend) return invoke<number>("agent_hub_websocket_idle_minutes");
      const saved = localStorage.getItem(idleKey);
      return saved === null ? DEFAULT_WEBSOCKET_IDLE_MINUTES : Number(saved);
    },
    async write(minutes) {
      if (hasLocalBackend) return invoke<number>("set_agent_hub_websocket_idle_minutes", { minutes });
      if (!validWebSocketIdleMinutes(minutes) || !await webSockets.read("agentHub")) {
        throw new Error("client.configEditor.couldNotSavePleaseTryAgain");
      }
      localStorage.setItem(idleKey, String(minutes));
      return minutes;
    },
  } satisfies SettingsStore<number>,
  imageReuse: toggle("proxy_image_reuse", "image-reuse", true),
};
