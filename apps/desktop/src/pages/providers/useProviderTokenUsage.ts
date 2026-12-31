import { useEffect, useMemo, useState } from "react";
import { loadProviderTokenUsage, subscribeToTokenUsageChanges } from "../../api/backend";
import type { Provider, ProviderTokenUsageTotals } from "../../types";
import { createProviderTokenUsageLookup } from "../../utils/providerTokenUsage";
import { invalidateCustomTokenCostRulesCache, TOKEN_COST_CUSTOM_RULES_EVENT } from "../../utils/tokenCost";
import { TOKEN_COST_REFERENCE_MODEL_EVENT } from "../../utils/tokenCostPresets";
import {
  FAST_MODE_COST_MULTIPLIER_EVENT,
  FAST_MODE_COST_MULTIPLIER_STORAGE_KEY,
} from "../../utils/tokenCostFastMode";
import {
  LONG_CONTEXT_COST_EVENT, LONG_CONTEXT_COST_STORAGE_KEY, MODEL_LONG_CONTEXT_THRESHOLD_STORAGE_KEY,
} from "../../utils/tokenCostLongContext";

export function useProviderTokenUsage(tokenUsageRefreshSeconds: number, providers: Provider[], enabled: boolean) {
  const [providerTokenUsage, setProviderTokenUsage] = useState<ProviderTokenUsageTotals[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let refreshing = false;
    let dirty = false;
    const refresh = async () => {
      if (refreshing) { dirty = true; return; }
      dirty = false;
      refreshing = true;
      const today = new Date();
      const startTs = Math.floor(new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate(),
      ).getTime() / 1_000);
      try {
        const totals = await loadProviderTokenUsage(startTs, providers);
        if (active) setProviderTokenUsage(totals);
      } catch {
        // Keep the last successful values when token statistics are temporarily unavailable.
      } finally {
        refreshing = false;
        if (active && dirty) void refresh();
      }
    };
    void refresh();
    const unsubscribe = subscribeToTokenUsageChanges(() => void refresh());
    const refreshStoredMultiplier = (event: StorageEvent) => {
      if (event.storageArea !== window.localStorage
        || (event.key !== null && event.key !== FAST_MODE_COST_MULTIPLIER_STORAGE_KEY
          && event.key !== LONG_CONTEXT_COST_STORAGE_KEY
          && event.key !== MODEL_LONG_CONTEXT_THRESHOLD_STORAGE_KEY)) return;
      invalidateCustomTokenCostRulesCache();
      void refresh();
    };
    window.addEventListener(TOKEN_COST_CUSTOM_RULES_EVENT, refresh);
    window.addEventListener(TOKEN_COST_REFERENCE_MODEL_EVENT, refresh);
    window.addEventListener(FAST_MODE_COST_MULTIPLIER_EVENT, refresh);
    window.addEventListener(LONG_CONTEXT_COST_EVENT, refresh);
    window.addEventListener("storage", refreshStoredMultiplier);
    return () => {
      active = false;
      unsubscribe();
      window.removeEventListener(TOKEN_COST_CUSTOM_RULES_EVENT, refresh);
      window.removeEventListener(TOKEN_COST_REFERENCE_MODEL_EVENT, refresh);
      window.removeEventListener(FAST_MODE_COST_MULTIPLIER_EVENT, refresh);
      window.removeEventListener(LONG_CONTEXT_COST_EVENT, refresh);
      window.removeEventListener("storage", refreshStoredMultiplier);
    };
  }, [enabled, providers, tokenUsageRefreshSeconds]);

  return useMemo(
    () => createProviderTokenUsageLookup(providerTokenUsage),
    [providerTokenUsage],
  );
}
