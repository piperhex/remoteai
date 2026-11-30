import { prepareBackendTests } from "../../scripts/testing/prepareBackendTests";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

prepareBackendTests();

const events = vi.hoisted(() => ({ listen: vi.fn(), hosted: vi.fn() }));
vi.mock("@tauri-apps/api/event", () => ({ listen: events.listen, emit: vi.fn() }));
vi.mock('../../../../shared/conversation/backendEvents', () => ({
  subscribeHostedInvalidation: events.hosted, subscribeHostedBackendEvent: vi.fn(),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function stubRuntime(runtime: "hosted" | "desktop") {
  const localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  vi.stubGlobal("window", Object.assign(new EventTarget(), {
    ...(runtime === "desktop" ? { __TAURI_INTERNALS__: {} } : {}),
    localStorage, location: { hostname: "localhost" }, setInterval, clearInterval,
  }));
  vi.stubGlobal("document", {
    querySelector: () => runtime === "hosted" ? { getAttribute: () => "hosted" } : null,
  });
}

beforeEach(() => { vi.resetModules(); events.listen.mockReset(); events.hosted.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("Provider event subscriptions", () => {
  it("uses real hosted events and coalesces overlapping refreshes until cleanup", async () => {
    stubRuntime("hosted");
    const { subscribeToProviderEvents } = await import("./backend");
    vi.useFakeTimers();
    Object.assign(window, { setInterval, clearInterval });
    const pending = deferred<void>();
    const refresh = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(undefined);
    const stop = vi.fn();
    events.hosted.mockReturnValue(stop);
    const unsubscribe = subscribeToProviderEvents(refresh);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).not.toHaveBeenCalled();
    expect(events.hosted).toHaveBeenCalledWith('providers-changed', expect.any(Function));
    const changed = events.hosted.mock.calls[0][1] as () => Promise<void> | undefined;
    const first = changed(); changed(); changed();
    expect(refresh).toHaveBeenCalledOnce();

    pending.resolve();
    await first;
    expect(refresh).toHaveBeenCalledTimes(2);
    unsubscribe();
    await changed();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(stop).toHaveBeenCalledOnce();
  });

  it("ignores desktop events after cleanup while asynchronous unlisten is still pending", async () => {
    stubRuntime("desktop");
    const registered = deferred<() => void>();
    events.listen.mockReturnValue(registered.promise);
    const { subscribeToProviderEvents } = await import("./backend");
    const refresh = vi.fn().mockResolvedValue(undefined);
    const unsubscribe = subscribeToProviderEvents(refresh);
    const onChange = events.listen.mock.calls[0][1] as () => void | Promise<void>;
    await onChange();
    expect(refresh).toHaveBeenCalledOnce();
    unsubscribe();
    await onChange();
    expect(refresh).toHaveBeenCalledOnce();

    const unlisten = vi.fn();
    registered.resolve(unlisten);
    await registered.promise;
    expect(unlisten).toHaveBeenCalledOnce();
  });
});
