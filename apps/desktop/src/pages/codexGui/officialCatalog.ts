import { randomUUID } from "../../../../../shared/crypto/randomUUID";
import { guiApi } from "../../../../../shared/conversation/api";
import type { ListResponse, Model } from "../../../../../shared/conversation/types";
import { MODEL_CATALOG_TIMEOUT_MS, ModelCatalogTimeout } from "./modelCatalogTimeout";

export const ADMIN_MODEL_DELAY_MS = 30_000;
export interface UpstreamCatalog { accountId: string; provider?: boolean }

/** The first usable list unblocks the composer. Only the official response can replace a backup. */
export async function readUpstreamCatalog(
  { accountId, provider }: UpstreamCatalog, signal: AbortSignal, publishBackup: (models: Model[]) => Promise<void>,
) {
  const refreshId = randomUUID();
  const deadline = performance.now() + MODEL_CATALOG_TIMEOUT_MS;
  const request = (source: "official" | "admin" | "provider" | "cancel") =>
    guiApi.request<ListResponse<Model>>({ operation: "models", discovery: { refreshId, accountId, source } });
  const read = async (source: "official" | "admin") => {
    const page = await request(source).catch(() => undefined);
    return { source, models: page?.data?.length ? page.data : undefined };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    // The backend also supersedes older requests when it receives the next refresh.
    void request("cancel").catch(() => {});
  };
  signal.addEventListener("abort", cancel, { once: true });
  try {
    // An upstream Provider owns its own list and must never inherit an unrelated Admin backup.
    if (provider) return (await request("provider")).data;
    const official = read("official");
    const delay = new Promise<undefined>(resolve => {
      timer = setTimeout(() => resolve(undefined), ADMIN_MODEL_DELAY_MS);
    });
    const first = await Promise.race([official, delay]);
    clearTimeout(timer);
    if (signal.aborted || performance.now() >= deadline) throw new ModelCatalogTimeout();
    if (first?.models) return first.models;
    const admin = read("admin");
    if (first) return (await admin).models ?? [];
    const winner = await Promise.race([official, admin]);
    if (winner.source === "admin" && winner.models && !signal.aborted) await publishBackup(winner.models);
    const models = (await official).models ?? (await admin).models;
    if (performance.now() >= deadline) throw new ModelCatalogTimeout();
    return models ?? [];
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
