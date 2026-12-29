import type { Account, Provider, ProviderApiFormat, ModelFingerprintTarget } from "../../types";
import type { Translate } from "../../i18n";

export const DEFAULT_OFFICIAL_FINGERPRINT_MODEL = "gpt-6-astra";

export function providerFingerprintApiFormat(provider: Provider): ProviderApiFormat {
  return provider.modelApiFormats[provider.model] ?? provider.apiFormat;
}

export function supportsModelFingerprint(provider: Provider): boolean {
  if (provider.kind !== "custom" || !provider.hasApiKey || !provider.baseUrl.trim() || !provider.model.trim()) return false;
  const options = provider.requestOptions;
  if (options && (options.useFullUrl || Object.keys(options.headers).length || Object.keys(options.body).length)) {
    return false;
  }
  const format = providerFingerprintApiFormat(provider);
  return format === "openaiResponses" || format === "openaiChat";
}

export function modelFingerprintActionLabel(t: Translate): string {
  return t("providers.fingerprint.action");
}

export function providerFingerprintTarget(provider: Provider): ModelFingerprintTarget {
  return { kind: "provider", id: provider.id, name: provider.name, model: provider.model };
}

export function officialFingerprintTarget(
  account: Account,
  model = DEFAULT_OFFICIAL_FINGERPRINT_MODEL,
): ModelFingerprintTarget {
  return { kind: "official", id: account.id, name: account.email, model };
}

export function fingerprintTargetKey(target: ModelFingerprintTarget): string {
  return `${target.kind}:${target.id}:${target.model}`;
}

/**
 * Official targets are limited to Codex accounts by their construction helper. The
 * workbench sends these through the dedicated account-id IPC command, never the active
 * account or Provider.
 */
export function supportsFingerprintTarget(target: ModelFingerprintTarget, providers: Provider[]): boolean {
  if (target.kind === "official") return true;
  const provider = providers.find((entry) => entry.id === target.id);
  return provider ? supportsModelFingerprint(provider) : false;
}
