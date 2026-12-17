import type { Account } from "../../types";
import { ACCOUNT_TOTP, CHATGPT_ISSUER } from "../../../../../shared/totp/accountBinding";
import { normalizeTotpSecret, type TotpEntry } from "../../utils/totp";

const ACCOUNT_ENTRY_TIMESTAMP = "1970-01-01T00:00:00.000Z";

export function toBoundTotpEntries(accounts: Account[], linked?: ReadonlySet<string>): TotpEntry[] {
  return accounts.flatMap((account) => {
    if (linked?.has(account.id)) return [];
    try {
      const secret = normalizeTotpSecret(account.privateDetails.totpSecret);
      return [{
        id: `account:${account.id}`,
        issuer: CHATGPT_ISSUER,
        accountName: account.email,
        secret,
        ...ACCOUNT_TOTP,
        createdAt: ACCOUNT_ENTRY_TIMESTAMP,
        updatedAt: ACCOUNT_ENTRY_TIMESTAMP,
      }];
    } catch {
      // Accounts without a valid authenticator secret do not have a code to display.
      return [];
    }
  });
}
