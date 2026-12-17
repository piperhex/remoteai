import { useMemo } from "react";
import { TotpManager } from "../../components/TotpManager";
import type { useTotpEntries } from "../../hooks/useTotpEntries";
import type { Translate } from "../../i18n";
import type { Account } from "../../types";
import type { useAccountBinding } from "../../../../../shared/totp/useAccountBinding";
import { toBoundTotpEntries } from "./boundEntries";
import styles from "./index.module.less";

interface TotpPageProps {
  accounts: Account[];
  binding: ReturnType<typeof useAccountBinding>;
  manager: ReturnType<typeof useTotpEntries>;
  t: Translate;
}

export function TotpPage({ accounts, binding, manager, t }: TotpPageProps) {
  const boundEntries = useMemo(() => toBoundTotpEntries(accounts, binding.boundAccountIds),
    [accounts, binding.boundAccountIds]);
  return <section className={styles.page} aria-label={t("totp.title")}>
    <TotpManager boundEntries={boundEntries} badges={binding.badges} manager={manager} t={t} />
  </section>;
}
