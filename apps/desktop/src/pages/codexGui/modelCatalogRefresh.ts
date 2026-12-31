import { uiText } from "../../../../../shared/localization/uiText";
import type { GuiModelCatalog } from "./modelCatalog";
import { listenGuiEvent } from "../../../../../shared/conversation/backendEvents";
import { subscribeToProviderEvents } from "../../api/backend";

/** Refresh on source changes and reconnects. The Provider subscription already covers replay gaps. */
export function watchModelCatalog(catalog: GuiModelCatalog, report: (error: unknown) => void) {
  let stopped = false;
  const failed = () => { if (!stopped) report(uiText("client.conversation.couldNotUpdateTheModelListPleaseTryAgainShortly")); };
  const handleFailure = () => { /* The picker displays failures until recovery or an explicit retry. */ };
  const stopProviders = subscribeToProviderEvents(() => {
    if (!stopped) void catalog.invalidate().catch(handleFailure);
  });
  const unsubscribe = listenGuiEvent<{ revision?: number }>("codex-gui-account-changed", event => {
    void catalog.accountChanged(event?.revision)?.catch(handleFailure);
  }, { failed });
  return () => { stopped = true; stopProviders?.(); unsubscribe(); };
}
