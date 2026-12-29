import { withGuiToolWatch } from '../../../../../shared/remote-chat/toolUpdates';
import { watchLocalGuiTool } from '../../api/guiToolUpdates';
import { invoke } from "../../api/backend";
import { useChatUsage } from "../../../../../shared/remote-chat/client/useChatUsage";
import { displayText } from "../../../../../shared/localization/uiText";
export type { UsageSummary } from "../../../../../shared/remote-chat/usage";

function readUsage(threadId?: string) {
  return threadId ? invoke<unknown>("codex_gui_usage_summary", { threadId })
    : invoke<unknown>("codex_gui_usage_summary");
}

withGuiToolWatch(readUsage, watchLocalGuiTool);

export function useUsageStatus(active: boolean, threadId?: string) {
  const status = useChatUsage(readUsage, active, threadId);
  return { ...status, error: status.error ? displayText(status.error) : "" };
}
