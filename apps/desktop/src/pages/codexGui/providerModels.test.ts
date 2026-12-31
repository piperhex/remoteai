import { expect, it } from "vitest";
import type { AggregateApi, Provider } from "../../types";
import { providerModels } from "./providerModels";
import { cliMessageSelection, cliPickerModels, proxyCliModels } from "../../../../../shared/cli-gui/modelSelection";
import { modelSelectionError, resolveModelSelection } from "../../../../../shared/conversation/modelSelection";
import { orderedReasoningEfforts } from "../../../../../shared/remote-chat/composer";

const provider: Provider = {
  id: "relay", kind: "custom", name: "Relay", group: "", baseUrl: "https://example.com/v1",
  model: "deepseek-v3", models: ["deepseek-v3", "kimi-k3", "kimi-k3"],
  modelReasoningEfforts: { "kimi-k3": ["low", "high", "max"] }, modelContextWindows: {}, modelApiFormats: {},
  imageInputModels: [], imageInputModelsConfigured: false, modelSelectionControlledByCodex: true,
  fastModeEnabled: false, apiFormat: "openaiResponses", active: true, autoSwitchEnabled: false,
  hasApiKey: true, supportsDirectSwitch: false, balanceQueryUsesApiKey: true, hasBalanceQueryToken: false,
  hasWalletQueryToken: false, hasWalletLoginCredentials: false,
};

it("uses only the active third-party catalog and its configured reasoning levels", () => {
  const models = providerModels([{ ...provider, id: "inactive", active: false }, provider], [])!;
  expect(models.map((entry) => entry.model)).toEqual(["deepseek-v3", "kimi-k3"]);
  expect(models[0].isDefault).toBe(true);
  expect(models[1].supportedReasoningEfforts.map((entry) => entry.reasoningEffort)).toEqual(["low", "high", "max"]);
  expect(models[1].defaultReasoningEffort).toBe("high");
});

it("uses the advertised image input capabilities for each provider model", () => {
  const relay = { ...provider, imageInputModels: ["kimi-k3"] };
  const models = providerModels([relay], [])!;
  expect(models.map(model => model.inputModalities)).toEqual([["text"], ["text", "image"]]);
});

it("keeps Antigravity's advertised slider stops and restores saved variant IDs on all three engines", () => {
  const flash = "gemini-3.6-flash";
  const claude = "claude-opus-5-5";
  const managed: Provider = { ...provider, id: "antigravity_" + "a".repeat(32), model: flash,
    models: [flash, claude], imageInputModels: [flash, claude],
    modelReasoningEfforts: { [flash]: ["medium", "high"], [claude]: ["low", "medium", "high", "max"] } };
  const models = providerModels([managed], [])!;
  const catalog = { status: "ready" as const, models: proxyCliModels(models), modes: [] };
  const old = { model: flash + "-medium", effort: "high" };
  for (const picker of [models, cliPickerModels(catalog.models)]) {
    expect(picker.map(option => option.model)).toEqual([flash, claude]);
    expect(orderedReasoningEfforts(picker[0]).map(item => item.reasoningEffort)).toEqual(["medium", "high"]);
    expect(resolveModelSelection(picker, old)).toEqual({ model: flash, effort: "medium" });
    expect(modelSelectionError(picker, { model: flash + "-low", effort: "high" }))
      .toBe("client.chat.modelUnavailableForAccount");
    expect(modelSelectionError(picker, { model: flash, effort: "persistent" }))
      .toBe("client.chat.effortUnavailableForAccount");
  }
  expect(cliMessageSelection({ catalog, ...old })).toEqual({ model: flash, effort: "medium" });
  expect(cliMessageSelection({ catalog, model: claude, effort: "max" })).toEqual({ model: claude, effort: "max" });
  expect(resolveModelSelection(providerModels([{ ...managed, id: "other" }], [])!, old)).toEqual(old);
});

it("requires image input for every routed model and keeps incomplete account catalogs unknown", () => {
  const aggregate: AggregateApi = { id: "pool", name: "Pool", model: "public",
    memberProviderIds: ["relay", "second"], memberModels: { relay: "kimi-k3", second: "other" },
    enabled: true, active: true, memberConversationCounts: {} };
  const first = { ...provider, imageInputModels: ["kimi-k3"] };
  const second = { ...provider, id: "second", imageInputModels: ["other"] };
  const inputs = (members: Provider[]) => providerModels(members, [aggregate])![0].inputModalities;
  expect(inputs([first, second])).toEqual(["text", "image"]);
  expect(inputs([provider, second])).toEqual(["text"]);
  expect(inputs([first])).toBeUndefined();
});

it("shows only the model that a fixed Provider actually forwards to", () => {
  expect(providerModels([{ ...provider, modelSelectionControlledByCodex: false }], [])?.map((entry) => entry.model))
    .toEqual(["deepseek-v3"]);
});

it("keeps the live Codex catalog for official accounts and upstream Remote AI Providers", () => {
  expect(providerModels([], [])).toBeNull();
  expect(providerModels([{ ...provider, active: false }], [])).toBeNull();
  expect(providerModels([{ ...provider, kind: "openai" }], [])).toBeNull();
});

it("keeps an empty third-party catalog separate from the account catalog", () => {
  expect(providerModels([{ ...provider, model: "", models: [] }], [])).toEqual([]);
});

it("uses the aggregate's fixed model and reasoning supported by all members", () => {
  const aggregate: AggregateApi = { id: "aggregate", name: "Pool", model: "kimi-k3",
    memberProviderIds: ["relay", "second"], enabled: true, active: true, memberConversationCounts: {} };
  const models = providerModels([provider, { ...provider, id: "second", active: false,
    modelReasoningEfforts: { "kimi-k3": ["high"] } }], [aggregate])!;
  expect(models.map((entry) => entry.model)).toEqual(["kimi-k3"]);
  expect(models[0].supportedReasoningEfforts).toEqual([{ reasoningEffort: "high", description: "" }]);
});

it("maps per-service reasoning capabilities to the aggregate's public model", () => {
  const aggregate: AggregateApi = { id: "aggregate", name: "Pool", model: "shared",
    memberProviderIds: ["relay", "second"], memberModels: { relay: "kimi-k3", second: "vendor/kimi" },
    enabled: true, active: true, memberConversationCounts: {} };
  const models = providerModels([provider, { ...provider, id: "second", active: false,
    modelReasoningEfforts: { "vendor/kimi": ["high"] } }], [aggregate])!;
  expect(models[0].model).toBe("shared");
  expect(models[0].supportedReasoningEfforts.map(effort => effort.reasoningEffort)).toEqual(["high"]);
});
