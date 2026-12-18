import { invoke } from "./backend";
import { GUI_CODEX_HOME_ID } from "../types";
import type {
  CodexConfigClient, CodexConfigDiagnostic, CodexConfigDocument,
} from "../../../../shared/codex-config/client";

export function localCodexConfig(homeId: string): CodexConfigClient {
  return {
    read: () => invoke<CodexConfigDocument>("read_codex_config_document", { homeId }),
    models: () => invoke<string[]>("read_admin_model_names"),
    validate: content => invoke<CodexConfigDiagnostic | null>("validate_codex_config_document", { content }),
    save: (content, expectedRevision) => invoke<CodexConfigDocument>("save_codex_config_document", {
      homeId, request: { content, expectedRevision },
    }),
    patch: request => invoke<CodexConfigDocument>("patch_codex_config_document", { homeId, request }),
  };
}

// The host owns this choice for both the local dialog and authenticated remote settings requests.
export const agentHubCodexConfig = localCodexConfig(GUI_CODEX_HOME_ID);
