import { uiText } from "../../../../../shared/localization/uiText";
import type { Account, Provider } from "../../types";
import type { AccountSummary } from "../../../../../shared/conversation/GuiAccountSummary";
import { useProviderWallet } from "./useProviderWallet";
import { accountSource, isAntigravityAccountId } from '../../../../../shared/accounts/source';

export function useProxyAccountSummary({ account, provider, thirdParty, active }: {
  account?: Account; provider?: Provider; thirdParty: boolean; active: boolean;
}): AccountSummary {
  const antigravity = provider && isAntigravityAccountId(provider.id);
  const wallet = useProviderWallet(antigravity ? undefined : provider, active);
  if (antigravity) return { detail: uiText('client.mobile.officialAccounts') };
  if (thirdParty) {
    const label = provider?.balancePlatform === 'codexSwitch'
      ? uiText('client.accounts.remainingQuota') : uiText('client.conversation.walletBalance');
    return { detail: wallet === null ? uiText('client.app.thirdPartyProvider') : `${label} ${wallet}` };
  }
  const plan = account && (account.plan.trim() || uiText('client.conversation.unknownPlan'));
  if (account && accountSource(account) === 'claudeCode') return { plan, detail: 'Claude Code' };
  return { plan, remainingPercent: account?.usage.primary?.remainingPercent };
}
