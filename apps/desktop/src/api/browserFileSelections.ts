import { randomUUID } from "../../../../shared/crypto/randomUUID";
import { hostedFetch } from "../../../../shared/platform/localBackend";
import type { CodexThreadBundlePreview, CodexThreadBundleResult, DreamSkinImportOptions, DreamSkinStatus } from "../types";
import { chooseBrowserFile, FILE_TRANSFER_PREFIX, startBrowserDownload, transferError } from "./browserFileTransfers";
import type { DownloadTicket } from "./browserFileTransfers";

const SELECTION_LIFETIME_MS = 30 * 60 * 1000;
const MAX_THREAD_PACKAGE_BYTES = 512 * 1024 * 1024;
const MAX_IMAGE_BYTES = 16 * 1024 * 1024;
type SelectionKind = "thread-package" | "dream-skin";
interface Selection { file: File; kind: SelectionKind; timer: ReturnType<typeof setTimeout> }
const selections = new Map<string, Selection>();

export function releaseBrowserFileSelection(handle: string | null) {
  if (!handle) return;
  const selected = selections.get(handle);
  if (selected) clearTimeout(selected.timer);
  selections.delete(handle);
}

async function chooseSelection(kind: SelectionKind) {
  const file = await chooseBrowserFile(kind === "thread-package" ? ".zip" : ".png,.jpg,.jpeg,.webp");
  if (!file) return null;
  const limit = kind === "thread-package" ? MAX_THREAD_PACKAGE_BYTES : MAX_IMAGE_BYTES;
  if (file.size > limit) throw transferError(413, limit / 1024 / 1024);
  for (const [handle, selection] of selections) if (selection.kind === kind) releaseBrowserFileSelection(handle);
  // This browser-only handle is never a host path. Only its File's bytes cross the network.
  const handle = `browser-file:${randomUUID()}/${file.name.replace(/[\\/]/g, "_")}`;
  const timer = setTimeout(() => releaseBrowserFileSelection(handle), SELECTION_LIFETIME_MS);
  selections.set(handle, { file, kind, timer });
  return handle;
}

export const chooseBrowserThreadPackage = () => chooseSelection("thread-package");

export async function chooseBrowserDreamSkinImage() {
  const path = await chooseSelection("dream-skin");
  return path ? { status: "selected", path } as const : { status: "cancelled" } as const;
}

function selectedFile(handle: string, kind: SelectionKind) {
  const selected = selections.get(handle);
  if (!selected || selected.kind !== kind) throw transferError();
  return selected.file;
}

async function uploadSelection<T>(options: {
  route: string; file: File; metadata: object; limit: number;
}): Promise<T> {
  const metadata = new TextEncoder().encode(JSON.stringify(options.metadata));
  const prefix = new Uint8Array(4);
  new DataView(prefix.buffer).setUint32(0, metadata.length);
  const response = await hostedFetch(`${FILE_TRANSFER_PREFIX}specialized/${options.route}`, {
    method: "POST", headers: { "Content-Type": "application/octet-stream" },
    body: new Blob([prefix, metadata, options.file]),
  });
  if (!response.ok) {
    if (response.status === 409 && options.route === "dream-skin") throw new Error("DREAM_SKIN_RESTART_REQUIRED");
    throw transferError(response.status, options.limit / 1024 / 1024);
  }
  return await response.json() as T;
}

export function previewBrowserThreadImport(handle: string, homeId?: string) {
  return uploadSelection<CodexThreadBundlePreview>({ route: "thread-preview",
    file: selectedFile(handle, "thread-package"), metadata: { homeId }, limit: MAX_THREAD_PACKAGE_BYTES });
}

export async function importBrowserThreads(handle: string, sessionIds: string[], homeId?: string) {
  const result = await uploadSelection<CodexThreadBundleResult>({ route: "thread-import",
    file: selectedFile(handle, "thread-package"), metadata: { homeId, sessionIds }, limit: MAX_THREAD_PACKAGE_BYTES });
  releaseBrowserFileSelection(handle);
  return result;
}

export async function saveBrowserThreadPackage(sessionIds: string[], homeId?: string) {
  const response = await hostedFetch(`${FILE_TRANSFER_PREFIX}specialized/thread-export`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ homeId, sessionIds }),
  });
  if (!response.ok) throw transferError(response.status, MAX_THREAD_PACKAGE_BYTES / 1024 / 1024);
  const ticket = await response.json() as DownloadTicket & { result: CodexThreadBundleResult };
  startBrowserDownload(ticket);
  return ticket.result;
}

export async function importBrowserDreamSkinImage(
  handle: string, options: DreamSkinImportOptions, restartConfirmed?: boolean,
) {
  const result = await uploadSelection<DreamSkinStatus>({ route: "dream-skin",
    file: selectedFile(handle, "dream-skin"), metadata: { options, restartConfirmed }, limit: MAX_IMAGE_BYTES });
  releaseBrowserFileSelection(handle);
  return result;
}
