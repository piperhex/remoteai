import { uiText } from "../../../../../shared/localization/uiText";
import type { GuiModelCatalog } from "./modelCatalog";
import { subscribeGuiEvent } from "../../../../../shared/conversation/webEvents";
import { subscribeToProviderEvents } from "../../api/backend";

/** Only real account/Provider changes invalidate the catalog; time and hosted polls do not. */
export function watchModelCatalog(catalog: GuiModelCatalog, report: (error: unknown) => void) {
  let stopped = false;
  let unsubscribe: (() => void) | undefined;
  const failed = () => { if (!stopped) report(uiText("client.conversation.couldNotUpdateTheModelListPleaseTryAgainShortly")); };
  const handleFailure = () => { /* The picker displays failures until recovery or an explicit retry. */ };
  const stopProviders = subscribeToProviderEvents(() => {
    if (!stopped) void catalog.invalidate().catch(handleFailure);
  });
  void subscribeGuiEvent<{ revision?: number }>("codex-gui-account-changed", event => {
    if (!stopped) void catalog.accountChanged(event?.revision)?.catch(handleFailure);
  }).then((stop) => {
    if (stopped) stop();
    else unsubscribe = stop;
  }).catch(failed);
  return () => { stopped = true; stopProviders?.(); unsubscribe?.(); };
}
