import { hostedFetch } from "../../../../shared/platform/localBackend";
import { uiText } from "../../../../shared/localization/uiText";
import type { AccountArchiveImportResult } from "../types";
import { startHostedDownload as startBrowserDownload } from "../../../../shared/platform/hostedDownload";
import type { HostedDownloadTicket } from "../../../../shared/platform/hostedDownload";
export { startBrowserDownload };

export const FILE_TRANSFER_PREFIX = "/__codex_switch__/files/";
export const MAX_JSON_IMPORT_BYTES = 20 * 1024 * 1024;
export const MAX_ARCHIVE_IMPORT_BYTES = 64 * 1024 * 1024;
export type BrowserJsonImportKind = "account-json" | "compatible-json" | "sub2api-json";
export type BrowserImportKind = BrowserJsonImportKind | "auth" | "account-archive";
export type BrowserExportKind = "account-archive" | "diagnostics";
interface JsonImportResult { importedIds: string[]; skipped: string[] }
export type DownloadTicket = HostedDownloadTicket;

export function transferError(status?: number, size = 64) {
  if (status === 413) return new Error(uiText("client.desktopMisc.fileTransferTooLarge", { size }));
  if (status === 429) return new Error(uiText("client.desktopMisc.fileTransferBusy"));
  return new Error(uiText("client.desktopMisc.fileTransferFailed"));
}

/** The selected file belongs to the browser device. Its path is never sent to the host. */
export function chooseBrowserTransferFile(kind: BrowserImportKind): Promise<File | null> {
  const accept = kind === "account-archive" ? ".cs" : kind === "account-json" ? ".json,.jsonl,.ndjson" : ".json";
  return chooseBrowserFile(accept);
}

export function chooseBrowserFile(accept: string): Promise<File | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.hidden = true;
    const finish = (file: File | null) => { input.remove(); resolve(file); };
    input.addEventListener("cancel", () => finish(null), { once: true });
    input.addEventListener("change", () => finish(input.files?.[0] ?? null), { once: true });
    document.body.append(input);
    try { input.click(); } catch (error) { input.remove(); reject(error); }
  });
}

export async function uploadBrowserFile<T>(kind: BrowserImportKind, file: File, signal?: AbortSignal): Promise<T> {
  const limit = kind === "account-archive" ? MAX_ARCHIVE_IMPORT_BYTES : MAX_JSON_IMPORT_BYTES;
  if (file.size > limit) throw transferError(413, limit / 1024 / 1024);
  const response = await hostedFetch(`${FILE_TRANSFER_PREFIX}import/${kind}`, {
    method: "POST", body: file, signal, headers: { "Content-Type": "application/octet-stream" },
  });
  // Never display raw server/parser errors: they can contain local paths or account secrets.
  if (!response.ok) throw transferError(response.status, limit / 1024 / 1024);
  return await response.json() as T;
}

export async function chooseBrowserAuthImport() {
  const file = await chooseBrowserTransferFile("auth");
  if (!file) return { status: "cancelled" } as const;
  const id = await uploadBrowserFile<string>("auth", file);
  return { status: "imported", id } as const;
}

export async function chooseBrowserJsonImport(kind: BrowserJsonImportKind) {
  const file = await chooseBrowserTransferFile(kind);
  if (!file) return { status: "cancelled" } as const;
  const result = await uploadBrowserFile<JsonImportResult>(kind, file);
  return { status: "imported", ids: result.importedIds, skipped: result.skipped } as const;
}

export async function chooseBrowserArchiveImport() {
  const file = await chooseBrowserTransferFile("account-archive");
  if (!file) return { status: "cancelled" } as const;
  const result = await uploadBrowserFile<AccountArchiveImportResult>("account-archive", file);
  return { status: "imported", result } as const;
}

/** Delegate the body to the browser download manager, without accumulating a Blob in JS memory. */
export async function downloadBrowserExport(kind: BrowserExportKind, signal?: AbortSignal) {
  const response = await hostedFetch(`${FILE_TRANSFER_PREFIX}export/${kind}`, { method: "POST", signal });
  if (!response.ok) throw transferError(response.status);
  const ticket = await response.json() as DownloadTicket;
  startBrowserDownload(ticket, signal);
  return { status: "exported", path: ticket.filename } as const;
}
