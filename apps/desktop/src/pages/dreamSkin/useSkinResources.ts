import { useEffect, useState } from "react";
import { loadDreamSkinResourcesStatus } from "../../api/backend";
import { watchLocalGuiTool } from "../../api/guiToolUpdates";
import type { DreamSkinResourcesStatus } from "../../types";

export function useSkinResources(revision = 0) {
  const state = useState<DreamSkinResourcesStatus | null>(null);
  const [, setResources] = state;
  useEffect(() => {
    let cancelled = false;
    let sequence = 0;
    const stop = watchLocalGuiTool<DreamSkinResourcesStatus>({ operation: "dreamSkinResources" }, next => {
      sequence++;
      if (!cancelled) setResources(next);
    }, () => {
      const request = ++sequence;
      void loadDreamSkinResourcesStatus().then(next => {
        if (!cancelled && request === sequence) setResources(next);
      }).catch(error => {
        if (cancelled || request !== sequence) return;
        setResources(current => ({
          installed: false, downloadedBytes: 0, ...current, phase: "error", error: String(error),
        }));
      });
    });
    return () => { cancelled = true; stop(); };
  }, [revision, setResources]);
  return state;
}
