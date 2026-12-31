import { check, type Update } from "@tauri-apps/plugin-updater";
import { AppUpdateCheckTimeoutError } from "./appUpdateErrors";
import { enablePeerDownload } from "./appUpdateDownload";

const UPDATE_CHECK_REQUEST_TIMEOUT_MS = 10_000;
export const UPDATE_CHECK_DEADLINE_MS = 30_000;

async function checkOnce(isExpired: () => boolean): Promise<Update | null> {
  const update = await check({ timeout: UPDATE_CHECK_REQUEST_TIMEOUT_MS });
  if (!isExpired()) return update ? enablePeerDownload(update) : null;
  // A timed-out IPC call can still return a resource. Never replace the pending download with it.
  await update?.close();
  throw new AppUpdateCheckTimeoutError();
}

export async function checkAvailableAppUpdate(): Promise<Update | null> {
  let expired = false;
  let timer: number | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = window.setTimeout(() => {
      expired = true;
      reject(new AppUpdateCheckTimeoutError());
    }, UPDATE_CHECK_DEADLINE_MS);
  });
  try {
    // Another check requires a new release event or an explicit user action.
    return await Promise.race([checkOnce(() => expired), deadline]);
  } catch (error) {
    if (/timed out|timeout/i.test(String(error))) throw new AppUpdateCheckTimeoutError();
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}
