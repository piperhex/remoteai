import { expect, it } from "vitest";
import { antigravityLabels } from "./antigravityLabels";
import type { Provider } from "../../types";

it("limits versioned menu labels to managed Antigravity catalogs", () => {
  const provider = { id: "antigravity_" + "a".repeat(32), models: ["gemini-4-hydrogen-tiered"] } as Provider;
  const label = antigravityLabels(provider)!;
  expect(label("gemini-4-hydrogen-tiered")).toEqual({ antigravity: true, displayName: "Gemini 4 Hydrogen Tiered" });
  expect(label("claude-opus-5-5").displayName).toBe("Claude Opus 5.5");
  expect(label("custom-1").displayName).toBe("custom-1");
  expect(antigravityLabels({ ...provider, id: "other" })).toBeUndefined();
});
