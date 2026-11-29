// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChromePluginStatus } from "../../../api/chromePlugin";
import { pluginPollingContract } from "../../../../scripts/testing/pluginPollingContract";
import { useChromePlugin } from "./useChromePlugin";

const api = vi.hoisted(() => ({ chromePluginStatus: vi.fn(), chromePluginAction: vi.fn() }));
vi.mock("../../../api/chromePlugin", () => api);

const installed: ChromePluginStatus = { installed: true, enabled: true, needsRepair: false,
  connectedBrowsers: 0, activeBrowsers: 0, version: "1.0.0", supported: true, extensionDirectory: "test" };
let root: Root;
let hook: ReturnType<typeof useChromePlugin>;
function Harness({ home = "first", active = true }: { home?: string; active?: boolean }) {
  hook = useChromePlugin(home, active);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  root = createRoot(document.createElement("div"));
  api.chromePluginStatus.mockResolvedValue(installed);
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });

it("prepares a missing built-in plugin once, including StrictMode and subsequent polling", async () => {
  api.chromePluginStatus.mockResolvedValue({ ...installed, installed: false, enabled: false });
  api.chromePluginAction.mockResolvedValue(installed);
  await act(async () => root.render(<StrictMode><Harness /></StrictMode>));
  expect(api.chromePluginAction).toHaveBeenCalledExactlyOnceWith("first", "ensureInstalled");
  expect(hook.status).toEqual(installed);
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(api.chromePluginAction).toHaveBeenCalledTimes(1);
});

it("keeps a stopped plugin disabled when visiting the card", async () => {
  api.chromePluginStatus.mockResolvedValue({ ...installed, enabled: false });
  await act(async () => root.render(<Harness />));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(hook.status?.enabled).toBe(false);
  expect(api.chromePluginAction).not.toHaveBeenCalled();
});

it("does not repeat failed automatic setup and allows an explicit retry", async () => {
  api.chromePluginStatus.mockResolvedValue({ ...installed, installed: false, enabled: false });
  api.chromePluginAction.mockRejectedValueOnce("设置未完成").mockResolvedValue(installed);
  await act(async () => root.render(<Harness />));
  await act(async () => vi.advanceTimersByTimeAsync(15000));
  expect(api.chromePluginAction).toHaveBeenCalledTimes(1);
  expect(hook.error).toBe("设置未完成");
  expect(hook.busy).toBe(false);
  await act(async () => { await hook.run("enable"); });
  expect(hook.status).toEqual(installed);
  expect(hook.error).toBe("");
});

it("does not prepare a missing plugin on an unsupported platform", async () => {
  api.chromePluginStatus.mockResolvedValue({ ...installed, installed: false, supported: false });
  await act(async () => root.render(<Harness />));
  expect(api.chromePluginAction).not.toHaveBeenCalled();
});


pluginPollingContract({ installed, status: api.chromePluginStatus, action: api.chromePluginAction,
  Harness, readRoot: () => root, readHook: () => hook });
