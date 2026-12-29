import { expect, it } from "vitest";
import type { ModelFingerprintTarget, Provider } from "../../types";
import { providerFingerprintApiFormat, supportsFingerprintTarget, supportsModelFingerprint } from "./modelFingerprint";

function provider(overrides: Partial<Provider> = {}): Provider {
  return {
    id: "provider-1", kind: "custom", name: "Test Provider", group: "",
    baseUrl: "https://example.test/v1", model: "test-model", models: ["test-model"],
    modelReasoningEfforts: {}, modelContextWindows: {}, modelApiFormats: {},
    imageInputModels: [], imageInputModelsConfigured: false, modelSelectionControlledByCodex: false,
    fastModeEnabled: false, apiFormat: "openaiResponses", active: false, autoSwitchEnabled: false,
    hasApiKey: true, supportsDirectSwitch: true, balanceQueryUsesApiKey: true,
    hasBalanceQueryToken: false, hasWalletQueryToken: false, hasWalletLoginCredentials: false,
    ...overrides,
  };
}

it("uses the model-specific API format when deciding whether detection is supported", () => {
  const value = provider({ apiFormat: "anthropicMessages", modelApiFormats: { "test-model": "openaiChat" } });
  expect(providerFingerprintApiFormat(value)).toBe("openaiChat");
  expect(supportsModelFingerprint(value)).toBe(true);
});

it("rejects providers without a key or with unsupported API formats", () => {
  expect(supportsModelFingerprint(provider({ kind: "openai" }))).toBe(false);
  expect(supportsModelFingerprint(provider({ hasApiKey: false }))).toBe(false);
  expect(supportsModelFingerprint(provider({ apiFormat: "anthropicMessages" }))).toBe(false);
  expect(supportsModelFingerprint(provider({ model: "" }))).toBe(false);
  expect(supportsModelFingerprint(provider({ requestOptions: { useFullUrl: true, headers: {}, body: {} } }))).toBe(false);
  expect(supportsModelFingerprint(provider({ requestOptions: { useFullUrl: false, headers: { "x-region": "west" }, body: {} } }))).toBe(false);
});

it("keeps official account targets eligible for the dedicated IPC path", () => {
  const target: ModelFingerprintTarget = {
    kind: "official", id: "account-1", name: "codex@example.test", model: "gpt-6-astra",
  };
  expect(supportsFingerprintTarget(target, [])).toBe(true);
});
