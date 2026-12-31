import { antigravityLabels } from "./antigravityLabels";
import type { AggregateApi, Provider } from "../../types";
import { defaultReasoningEfforts, normalizeModels } from "../providers/providerUtils";
import type { Model } from "../../../../../shared/conversation/types";
import { isAntigravityAccountId } from "../../../../../shared/accounts/source";

function modelOption(model: string, preferred: string, efforts = defaultReasoningEfforts(model)): Model {
  return {
    id: model, model, displayName: model, isDefault: model === preferred,
    defaultReasoningEffort: efforts.includes("high") ? "high" : efforts.at(-1) ?? "none",
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: "" })),
  };
}

// A fixed provider has one effective model. Aggregates accept images only if every member does.
function inputModalities(provider: Provider, model: string) {
  if (!Array.isArray(provider.imageInputModels)) return undefined;
  return provider.imageInputModels.includes(model) ? ["text", "image"] : ["text"];
}

function aggregateModalities(aggregate: AggregateApi, members: Provider[]) {
  const inputs = members.map(member => inputModalities(member, aggregate.memberModels?.[member.id] ?? aggregate.model));
  if (inputs.some(values => values && !values.includes("image"))) return ["text"];
  if (!inputs.length || inputs.length !== aggregate.memberProviderIds.length || inputs.includes(undefined)) {
    return undefined;
  }
  return ["text", "image"];
}

/** A null catalog uses Codex's account catalog; an empty catalog must stay empty. */
export function providerModels(providers: Provider[], aggregates: AggregateApi[]): Model[] | null {
  const aggregate = aggregates.find((entry) => entry.active);
  if (aggregate) {
    const members = providers.filter((entry) => aggregate.memberProviderIds.includes(entry.id));
    const configured = members.map((entry) => entry.modelReasoningEfforts[
      aggregate.memberModels?.[entry.id] ?? aggregate.model] ?? []);
    const efforts = configured[0]?.filter((effort) => configured.every((levels) => levels.includes(effort))) ?? [];
    return normalizeModels(aggregate.model, []).map(model => ({
      ...modelOption(model, aggregate.model, efforts.length ? efforts : undefined),
      inputModalities: aggregateModalities(aggregate, members),
    }));
  }
  const provider = providers.find((entry) => entry.active && entry.kind === "custom");
  if (!provider) return null;
  const labels = antigravityLabels(provider);
  // A fixed Provider rewrites every request to its selected model.
  const models = normalizeModels(provider.model, provider.modelSelectionControlledByCodex ? provider.models : []);
  const managed = isAntigravityAccountId(provider.id);
  return models.map(model => ({
    ...modelOption(model, provider.model, provider.modelReasoningEfforts[model]),
    ...(managed && provider.modelReasoningEfforts[model]?.length ? { effortSuffix: true } : {}),
    inputModalities: inputModalities(provider, model),
    ...labels?.(model),
  }));
}
