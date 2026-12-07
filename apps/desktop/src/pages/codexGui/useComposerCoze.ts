import { uiText } from '../../../../../shared/localization/uiText';
import { useEffect, useState } from "react";
import { guiApi } from "../../../../../shared/conversation/api";


export interface CozeReference { id: string; name: string; kind: string; description: string }

export function useComposerCoze(active: boolean) {
  const [result, setResult] = useState({ items: [] as CozeReference[], loading: false, failed: false });
  useEffect(() => {
    if (!active) return;
    let current = true;
    setResult({ items: [], loading: true, failed: false });
    void guiApi.request<CozeReference[]>({ operation: "cozeCatalog" }).then((items) => {
      if (current) setResult({ items, loading: false, failed: false });
    }).catch(() => {
      if (current) setResult({ items: [], loading: false, failed: true });
    });
    return () => { current = false; };
  }, [active]);
  const error = result.failed ? uiText("client.discovery.publishCoze") : "";
  return { items: result.items, loading: result.loading, error };
}
