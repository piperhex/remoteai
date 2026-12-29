// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAccountAutoRefresh, useAutoRefresh } from "./useAutoRefresh";

import { useUsageSubscription } from "../api/usageSubscription";
import { publishProviderBalance } from "../api/backend";
import { invoke } from "../../../../shared/platform/localBackend";
import { subscribeGuiEvent } from "../../../../shared/conversation/webEvents";

vi.mock("../api/backend", () => ({ publishProviderBalance: vi.fn() }));
vi.mock("../../../../shared/platform/localBackend", () => ({
  hasLocalBackend: true, isHostedWebApp: false, invoke: vi.fn(async () => {}),
}));
vi.mock("../../../../shared/conversation/webEvents", () => ({ subscribeGuiEvent: vi.fn() }));

let root: Root;
let settings: ReturnType<typeof useAutoRefresh>;
let current: ReturnType<typeof useAccountAutoRefresh>;
let receive: (message: unknown) => void;
const stop = vi.fn();

function Fixture({ id = "a" }: { id?: string }) {
  settings = useAutoRefresh();
  current = useAccountAutoRefresh();
  useUsageSubscription(["a", "b"], ["p"], settings.enabled ? settings.seconds : null);
  useUsageSubscription([id], [], current.enabled ? current.seconds : null);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.mocked(subscribeGuiEvent).mockImplementation(async (_name, callback) => { receive = callback; return stop; });
  window.localStorage.clear();
  root = createRoot(document.createElement("div"));
});

afterEach(async () => {
  await act(async () => root.unmount());
  await vi.advanceTimersByTimeAsync(0);
  expect(vi.getTimerCount()).toBe(0);
  window.localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("merges global and current interests and does not issue timed reads", async () => {
  await act(async () => root.render(<Fixture />));
  expect(invoke).toHaveBeenCalledExactlyOnceWith("set_usage_subscription", {
    policy: { accounts: [{ id: "a", seconds: 10 }, { id: "b", seconds: 600 }],
      providers: [{ id: "p", seconds: 600 }] }, connectionId: undefined,
  });
  await act(async () => vi.advanceTimersByTimeAsync(3_600_000));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => { settings.updateSeconds(2); current.updateSeconds(30); });
  expect(invoke).toHaveBeenLastCalledWith("set_usage_subscription", {
    policy: { accounts: [{ id: "a", seconds: 2 }, { id: "b", seconds: 2 }],
      providers: [{ id: "p", seconds: 2 }] }, connectionId: undefined,
  });
  receive({ id: "p", balance: { walletAmount: 1 } });
  expect(publishProviderBalance).toHaveBeenCalledWith("p", { walletAmount: 1 });
});

it("releases the subscription on disable and remembers preferences after remount", async () => {
  await act(async () => root.render(<Fixture />));
  await act(async () => { settings.setEnabled(false); current.setEnabled(false); current.updateSeconds(2); });
  expect(invoke).toHaveBeenLastCalledWith("set_usage_subscription", { policy: null, connectionId: undefined });
  expect(stop).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  await act(async () => root.render(<Fixture id="other" />));
  expect(current).toMatchObject({ enabled: false, seconds: 2 });
  expect(invoke).toHaveBeenCalledTimes(2);
  await act(async () => current.setEnabled(true));
  expect(invoke).toHaveBeenLastCalledWith("set_usage_subscription", {
    policy: { accounts: [{ id: "other", seconds: 2 }], providers: [] }, connectionId: undefined,
  });
});

it("serializes account switches and unmount behind an unfinished registration", async () => {
  let finish!: () => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise<void>(done => { finish = done; }));
  await act(async () => root.render(<Fixture />));
  await act(async () => root.render(<Fixture id="b" />));
  await act(async () => root.render(null));
  expect(invoke).toHaveBeenCalledTimes(1);
  await act(async () => finish());
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("set_usage_subscription", { policy: null, connectionId: undefined });
});
