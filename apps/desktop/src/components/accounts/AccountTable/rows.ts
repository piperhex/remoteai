import type { ReactNode } from 'react';
import type { Account } from '../../../types';
import type { AntigravityAccount } from '../../../../../../shared/accounts/antigravityAccounts';
import { antigravityPlan } from '../../../../../../shared/accounts/antigravityAccounts';

export interface AntigravityTableRow extends Pick<AntigravityAccount, 'active' | 'proxyRunning'> {
  accountSource: 'antigravity';
  id: string;
  email: string;
  plan: string;
  note?: undefined;
  group?: undefined;
  usage?: undefined;
  quota?: AntigravityAccount['usage'];
}

export type AccountTableRow = Account | AntigravityTableRow;

export function antigravityTableRow(account: AntigravityAccount): AntigravityTableRow {
  return { accountSource: 'antigravity', id: account.id, email: account.email, plan: antigravityPlan(account.plan),
    quota: account.usage, active: account.active, proxyRunning: account.proxyRunning };
}

export function isAntigravityRow(row: AccountTableRow): row is AntigravityTableRow {
  return row.accountSource === 'antigravity';
}

export function accountUsageCell(render: (account: Account) => ReactNode) {
  return (_: unknown, row: AccountTableRow) => isAntigravityRow(row) ? '—' : render(row);
}
