import { describe, expect, it } from "vitest";
import { computerUsePercent } from "../../../../../shared/conversation/computerUseSetup";
import { reduceEvent } from "../../../../../shared/conversation/events";
import type { GuiEvent } from "../../../../../shared/conversation/types";
import { applyChatEvent } from "../../../../../shared/remote-chat/client/events";
import { initialChatState } from "../../../../../shared/remote-chat/client/types";
import { initialState } from "./preferences";

describe("computer assistant installation", () => {
  it("bounds download progress and reserves completion for the ready event", () => {
    const percent = (downloaded: number, total?: number) =>
      computerUsePercent({ phase: "downloading", downloaded, total });
    expect(percent(-1, 10)).toBe(5);
    expect(percent(100, 0)).toBe(5);
    expect(percent(100)).toBe(5);
    expect(percent(Number.NaN, 1)).toBe(5);
    expect(percent(50, 100)).toBe(45);
    expect(percent(100, 100)).toBe(85);
    expect(percent(101, 100)).toBe(85);
  });

  const progress = { phase: "downloading", downloaded: 3, total: 10 } as const;
  const install: GuiEvent = { method: "computerUse/setup",
    params: { computerUseSetup: "installing", computerUseProgress: progress } };
  const local = reduceEvent(initialState(), install);
  const remote = applyChatEvent(initialChatState(), install);
  it.each(["ready", "failed", "installing"] as const)("clears obsolete bytes on %s without data", status => {
    const event = { method: "computerUse/setup", params: { computerUseSetup: status } };
    expect(local.computerUseProgress).toEqual(progress);
    expect(remote.computerUseProgress).toEqual(progress);
    for (const state of [reduceEvent(local, event), applyChatEvent(remote, event)]) {
      expect(state.computerUseSetup).toBe(status);
      expect(state.computerUseProgress).toBeUndefined();
    }
  });

  it("clears the bar on disconnect in both chat clients", () => {
    const event = { method: "connection/closed", params: {} };
    for (const state of [reduceEvent(local, event), applyChatEvent(remote, event)]) {
      expect(state.computerUseSetup).toBeUndefined();
      expect(state.computerUseProgress).toBeUndefined();
    }
  });
});
