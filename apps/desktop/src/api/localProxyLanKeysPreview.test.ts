// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import { previewCopyLocalProxyLanApiKey, previewDeleteLocalProxyLanApiKey, previewHasLocalProxyLanApiKey,
  previewLocalProxyLanApiKeys, previewSaveLocalProxyLanApiKey,
  previewSetLegacyLanApiKey } from "./localProxyLanKeysPreview";

beforeEach(() => { localStorage.clear(); });

it("generates distinct keys, copies the selected one, and preserves it when editing a limit", async () => {
  const [first] = previewSaveLocalProxyLanApiKey({ name: "First", enabled: true, quotaUsd: null });
  const [, second] = previewSaveLocalProxyLanApiKey({ name: "Second", enabled: true,
    apiKey: "custom-key-123456789", quotaUsd: 12.5 });
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  await previewCopyLocalProxyLanApiKey(first.id);
  expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^cs_[a-f0-9]{48}$/));
  previewSaveLocalProxyLanApiKey({ id: second.id, name: "Renamed", enabled: true, quotaUsd: 20 });
  await previewCopyLocalProxyLanApiKey(second.id);
  expect(writeText).toHaveBeenLastCalledWith("custom-key-123456789");
  expect(previewLocalProxyLanApiKeys()[1]).toMatchObject({ remainingUsd: 20, name: "Renamed" });
});

it("tracks LAN readiness when the default key is disabled, replaced or removed", () => {
  previewSetLegacyLanApiKey("custom-key-123456789");
  const [key] = previewLocalProxyLanApiKeys();
  expect(key).toMatchObject({ enabled: true, quotaUsd: null, usedTokens: 0 });
  expect(key).not.toHaveProperty("apiKey");
  previewSaveLocalProxyLanApiKey({ id: key.id, name: key.name, enabled: false, quotaUsd: null });
  expect(previewHasLocalProxyLanApiKey()).toBe(false);
  previewSetLegacyLanApiKey("replacement-key-123456789");
  expect(previewLocalProxyLanApiKeys()).toHaveLength(1);
  expect(previewHasLocalProxyLanApiKey()).toBe(true);
  previewDeleteLocalProxyLanApiKey(key.id);
  expect(previewLocalProxyLanApiKeys()).toEqual([]);
  expect(previewHasLocalProxyLanApiKey()).toBe(false);
});

it("clears incomplete usage only after an explicit acknowledgment", () => {
  const [key] = previewSaveLocalProxyLanApiKey({ name: "First", enabled: true, quotaUsd: 10 });
  const raw = JSON.parse(localStorage.getItem("codex-switch:local-proxy-lan-api-keys")!) as Record<string, unknown>[];
  raw[0].usageIncomplete = true;
  raw[0].unconfirmedRequests = 12;
  raw[0].usedCostUsd = 2;
  localStorage.setItem("codex-switch:local-proxy-lan-api-keys", JSON.stringify(raw));
  const input = { id: key.id, name: "Renamed", enabled: true, quotaUsd: 20 };
  expect(previewSaveLocalProxyLanApiKey(input)[0]).toMatchObject({ usageIncomplete: true, unconfirmedRequests: 12 });
  expect(previewSaveLocalProxyLanApiKey({ ...input, acknowledgeUsage: true })[0]).toMatchObject({
    usageIncomplete: false, unconfirmedRequests: 0, usedCostUsd: 2,
  });
});

it("migrates old incomplete flags and keeps a custom limit through toggles", () => {
  const [key] = previewSaveLocalProxyLanApiKey({ name: "First", enabled: true, quotaUsd: 10 });
  expect(key.usageReviewThreshold).toBe(1000);
  const raw = JSON.parse(localStorage.getItem("codex-switch:local-proxy-lan-api-keys")!) as Record<string, unknown>[];
  delete raw[0].unconfirmedRequests;
  delete raw[0].usageReviewThreshold;
  raw[0].usageIncomplete = true;
  localStorage.setItem("codex-switch:local-proxy-lan-api-keys", JSON.stringify(raw));
  expect(previewLocalProxyLanApiKeys()[0]).toMatchObject({ unconfirmedRequests: 1, usageReviewThreshold: 1000 });
  const input = { id: key.id, name: key.name, enabled: true, quotaUsd: 10 };
  previewSaveLocalProxyLanApiKey({ ...input, usageReviewThreshold: 50 });
  expect(previewSaveLocalProxyLanApiKey({ ...input, enabled: false })[0]).toMatchObject({
    unconfirmedRequests: 1, usageReviewThreshold: 50,
  });
});
