import { uiText } from "../../../../../shared/localization/uiText";
import { useEffect, useState } from "react";
import { queryProviderBalance, subscribeToProviderBalance } from "../../api/backend";
import type { Provider, ProviderBalance } from "../../types";
import { useCurrencyFormatter } from "../../hooks/useTokenCostDisplaySettings";

import { useUsageSubscription } from "../../api/usageSubscription";

export function useProviderWallet(provider: Provider | undefined, active: boolean) {
  const formatAmount = useCurrencyFormatter();
  const [result, setResult] = useState<{ id: string; balance: ProviderBalance } | null>(null);
  const id = provider?.id;
  const platform = provider?.balancePlatform;
  const balanceUrl = provider?.balanceQueryUrl;
  const walletUrl = provider?.walletQueryUrl;

  useUsageSubscription([], active && id && platform ? [id] : [], 60);

  useEffect(() => {
    setResult(null);
    if (!active || !id || !platform) return;
    let cancelled = false;
    let received = false;
    const update = (balance: ProviderBalance) => {
      received = true;
      if (!cancelled) setResult({ id, balance });
    };
    const unsubscribe = subscribeToProviderBalance(id, update);
    void queryProviderBalance(id).then(balance => { if (!received) update(balance); })
      .catch(() => { if (!cancelled && !received) setResult(null); });
    return () => { cancelled = true; unsubscribe(); };
  }, [active, id, platform, balanceUrl, walletUrl]);

  const balance = active && platform && result?.id === id ? result?.balance : null;
  if (platform === "codexSwitch") {
    if (balance?.apiUnlimited) return uiText("client.workspaceActions.noLimit");
    if (typeof balance?.apiAmount !== "number" || !Number.isFinite(balance.apiAmount)) return null;
    return formatAmount(balance.apiAmount, balance.apiUnit);
  }
  if (typeof balance?.walletAmount !== "number" || !Number.isFinite(balance.walletAmount)) return null;
  return formatAmount(balance.walletAmount, balance.walletUnit);
}
