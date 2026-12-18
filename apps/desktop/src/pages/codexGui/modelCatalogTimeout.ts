import { uiText } from "../../../../../shared/localization/uiText";

// A backup must share the original deadline, including time spent waiting for the official list.
export const MODEL_CATALOG_TIMEOUT_MS = 140_000;
export class ModelCatalogTimeout extends Error {
  constructor() { super(uiText("client.chat.loadingModelsTimedOutPleaseTryAgain")); }
}

/** Bound waits before the backend timeout starts; callers must still ignore late IPC replies. */
export async function withModelCatalogTimeout<T>(
  pending: Promise<T>, signal: AbortSignal, timeoutMs = MODEL_CATALOG_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort: (() => void) | undefined;
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      abort = () => reject(new Error(uiText("client.conversation.modelsAreSyncingPleaseTryAgainShortly")));
      if (signal.aborted) { abort(); return; }
      signal.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => reject(new ModelCatalogTimeout()), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
    if (abort) signal.removeEventListener("abort", abort);
  }
}
