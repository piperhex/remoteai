import { useEffect, type Dispatch, type MutableRefObject, type SetStateAction } from "react";
import { checkForUpdate } from "../api/backend";
import type { UpdateInfo } from "../types";
import { onReleaseChange } from '../../../../shared/app-update/releaseEvents';

interface BackgroundUpdateOptions {
  availableUpdateRef: MutableRefObject<UpdateInfo | null>;
  downloadUpdate: (update: UpdateInfo, promptWhenReady: boolean) => Promise<boolean>;
  downloadingUpdateRef: MutableRefObject<boolean>;
  setUpdateDownloaded: Dispatch<SetStateAction<boolean>>;
  updateDownloadedRef: MutableRefObject<boolean>;
  userInitiatedDownloadRef: MutableRefObject<boolean>;
}

export function useBackgroundUpdateCheck(options: BackgroundUpdateOptions) {
  useEffect(() => {
    let cancelled = false;
    let checking = false;
    let queued = false;
    const checkAndDownload = async () => {
      if (cancelled) return;
      if (checking) { queued = true; return; }
      if (options.downloadingUpdateRef.current || options.userInitiatedDownloadRef.current) return;
      checking = true;
      try {
        const replacePending = options.updateDownloadedRef.current;
        const previousVersion = options.availableUpdateRef.current?.latestVersion;
        const update = await checkForUpdate({ force: true, replacePending });
        if (cancelled || options.userInitiatedDownloadRef.current) return;
        if (!update || (replacePending && update.latestVersion === previousVersion)) return;
        if (replacePending) {
          options.updateDownloadedRef.current = false;
          options.setUpdateDownloaded(false);
        }
        await options.downloadUpdate(update, false);
      } catch {
        // A later release or manual check can recover a failed download.
      } finally {
        checking = false;
        if (queued) { queued = false; void checkAndDownload(); }
      }
    };
    void checkAndDownload();
    const stop = onReleaseChange('desktop', () => void checkAndDownload());
    return () => {
      cancelled = true;
      stop();
    };
  }, [options]);
}
