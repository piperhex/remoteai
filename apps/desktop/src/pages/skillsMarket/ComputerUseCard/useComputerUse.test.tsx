// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ComputerUseStatus } from "../../../api/computerUse";
import { pluginPollingContract } from "../../../../scripts/testing/pluginPollingContract";
import { useComputerUse } from "./useComputerUse";

const api = vi.hoisted(() => ({ computerUseStatus: vi.fn(), computerUseAction: vi.fn(),
  requestComputerUsePermission: vi.fn() }));
vi.mock("../../../api/computerUse", () => api);

const installed: ComputerUseStatus = { installed: true, enabled: true, needsRepair: false,
  version: "0.37.0", supported: true, permissions: null };
let root: Root;
let hook: ReturnType<typeof useComputerUse>;
function Harness({ home = "first", active = true }: { home?: string; active?: boolean }) {
  hook = useComputerUse(home, active);
  return null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  root = createRoot(document.createElement("div"));
  api.computerUseStatus.mockResolvedValue(installed);
});
afterEach(async () => { await act(async () => root.unmount()); vi.useRealTimers(); });

it("requests macOS permissions only after an action and pauses polling while settings open", async () => {
  let finish!: () => void;
  api.requestComputerUsePermission.mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
  await act(async () => root.render(<Harness />));
  await act(async () => vi.advanceTimersByTimeAsync(5000));
  expect(api.requestComputerUsePermission).not.toHaveBeenCalled();
  let pending!: Promise<boolean>;
  await act(async () => { pending = hook.requestPermission("screenRecording"); });
  expect(api.requestComputerUsePermission).toHaveBeenCalledWith("screenRecording");
  const polls = api.computerUseStatus.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(api.computerUseStatus).toHaveBeenCalledTimes(polls);
  expect(hook.busy).toBe(true);
  api.computerUseStatus.mockResolvedValue({ ...installed, permissions: { accessibility: true, screenRecording: true } });
  await act(async () => { finish(); await pending; });
  expect(hook.status?.permissions?.screenRecording).toBe(true);
  expect(hook.busy).toBe(false);
});


it.each(["enableAdministrator", "grantAdministrator"] as const)(
  "refreshes the saved opt-in after a declined %s and preserves the explicit retry", async action => {
  const waiting = { ...installed,
    administrator: { requested: true, active: false, inherited: false, attempted: true } };
  await act(async () => root.render(<Harness />));
  api.computerUseAction.mockRejectedValueOnce('UAC cancelled').mockResolvedValueOnce({ ...waiting,
    administrator: { ...waiting.administrator, active: true } });
  api.computerUseStatus.mockResolvedValue(waiting);
  await act(async () => { await hook.run(action); });
  expect(hook.error).toBe("");
  expect(hook.administratorError).toBe('UAC cancelled');
  expect(hook.status?.administrator?.requested).toBe(true);
  await act(async () => vi.advanceTimersByTimeAsync(10000));
  expect(api.computerUseAction).toHaveBeenCalledTimes(1);
  expect(hook.administratorError).toBe('UAC cancelled');
  await act(async () => { await hook.run("grantAdministrator"); });
  expect(hook.administratorError).toBe("");
  expect(hook.status?.administrator?.active).toBe(true);
});

pluginPollingContract({ installed, status: api.computerUseStatus, action: api.computerUseAction,
  Harness, readRoot: () => root, readHook: () => hook });
