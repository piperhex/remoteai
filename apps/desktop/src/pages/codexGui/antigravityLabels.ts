import type { Provider } from "../../types";
import { isAntigravityAccountId } from "../../../../../shared/accounts/source";

/** Preserve simple catalog labels. Versioned menus use readable names while keeping the wire ID. */
export function antigravityLabels(provider: Provider) {
  if (!isAntigravityAccountId(provider.id)) return;
  const versioned = provider.models.some(id => /^gemini-.+-(sonar|tiered)$/.test(id));
  return (id: string) => {
    const displayName = versioned && /^(gemini|claude)-/.test(id)
      ? id.replace(/^(claude-(?:opus|sonnet|haiku)-)(\d+)-(\d+)(?=-|$)/, "$1$2.$3")
        .split("-").map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(" ")
      : id;
    return { antigravity: true, displayName };
  };
}
