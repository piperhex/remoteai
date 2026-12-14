import { act, StrictMode, type ComponentType } from 'react';
import type { Root } from 'react-dom/client';
import { expect, it, vi, type Mock } from 'vitest';

type PollingStatus = { installed: boolean; enabled: boolean; needsRepair: boolean };
type HookState<Status> = { status: Status | null; error: string; run: (action: 'install') => Promise<boolean> };
type Contract<Status extends PollingStatus> = {
  installed: Status;
  status: Mock<(home: string) => Promise<Status>>;
  action: Mock<(home: string, action: 'install') => Promise<Status>>;
  reportsProgress?: boolean;
  Harness: ComponentType<{ home?: string; active?: boolean }>;
  readRoot: () => Root;
  readHook: () => HookState<Status>;
};

// Both implementations run every scenario. Only definitions are shared;
// installation and OS permission behavior stays in each hook's own suite.
export function pluginPollingContract<Status extends PollingStatus>(options: Contract<Status>) {
  pollingContract(options);
  lifecycleContract(options);
}

function pollingContract<Status extends PollingStatus>({
  installed, status, action, reportsProgress, Harness, readRoot, readHook,
}: Contract<Status>) {
  it("never overlaps status polling and stops when the card is inactive", async () => {
    let finish!: (status: Status) => void;
    status.mockReturnValue(new Promise<Status>((resolve) => { finish = resolve; }));
    await act(async () => readRoot().render(<Harness />));
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(status).toHaveBeenCalledTimes(1);
    await act(async () => finish(installed));
    await act(async () => readRoot().render(<Harness active={false} />));
    await act(async () => vi.advanceTimersByTimeAsync(15000));
    expect(status).toHaveBeenCalledTimes(1);
  });

  it("does not let a late status response overwrite a completed installation action", async () => {
    let finish!: (status: Status) => void;
    status.mockReturnValue(new Promise<Status>((resolve) => { finish = resolve; }));
    action.mockImplementation(() => Promise.resolve(installed));
    await act(async () => readRoot().render(<Harness />));
    await act(async () => { await readHook().run("install"); });
    await act(async () => finish({ ...installed, installed: false, enabled: false }));
    expect(readHook().status?.installed).toBe(true);
    expect(action).toHaveBeenCalledWith("first", "install", ...(reportsProgress ? [expect.any(Function)] : []));
  });

  it("preserves action errors through polling and clears them on a successful retry", async () => {
    action.mockRejectedValueOnce("安装未完成").mockImplementation(() => Promise.resolve(installed));
    await act(async () => readRoot().render(<Harness />));
    await act(async () => { await readHook().run("install"); });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(readHook().error).toBe("安装未完成");
    await act(async () => { await readHook().run("install"); });
    expect(readHook().error).toBe("");
  });

  it("isolates pending status responses when the selected home remounts the card", async () => {
    let finish!: (status: Status) => void;
    status.mockImplementation((home: string) => home === "first"
      ? new Promise<Status>((resolve) => { finish = resolve; })
      : Promise.resolve({ ...installed, enabled: false }));
    await act(async () => readRoot().render(<Harness key="first" />));
    await act(async () => readRoot().render(<Harness key="second" home="second" />));
    await act(async () => finish(installed));
    expect(readHook().status?.enabled).toBe(false);
  });
}

function lifecycleContract<Status extends PollingStatus>({
  installed, status, Harness, readRoot, readHook,
}: Contract<Status>) {
  it("finishes the initial check in StrictMode without waiting for the polling interval", async () => {
    await act(async () => readRoot().render(<StrictMode><Harness /></StrictMode>));
    expect(readHook().status).toEqual(installed);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("checks immediately after reactivation while an older request is pending", async () => {
    let finish!: (status: Status) => void;
    status.mockReturnValueOnce(new Promise<Status>((resolve) => { finish = resolve; }));
    await act(async () => readRoot().render(<Harness />));
    await act(async () => readRoot().render(<Harness active={false} />));
    await act(async () => readRoot().render(<Harness />));
    await act(async () => finish({ ...installed, needsRepair: true }));
    expect(readHook().status).toEqual(installed);
    expect(status).toHaveBeenCalledTimes(2);
  });

  it("does not publish a pending response or queue checks after deactivation", async () => {
    let finish!: (status: Status) => void;
    status.mockReturnValueOnce(new Promise<Status>((resolve) => { finish = resolve; }));
    await act(async () => readRoot().render(<Harness />));
    await act(async () => readRoot().render(<Harness active={false} />));
    await act(async () => finish(installed));
    expect(readHook().status).toBeNull();
    expect(status).toHaveBeenCalledTimes(1);
  });
}
