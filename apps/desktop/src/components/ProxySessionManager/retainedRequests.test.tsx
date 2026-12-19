// @vitest-environment jsdom
import { act, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RetainedView } from "../../../../../shared/RetainedView";
import { loadProxySessionHeaders, loadProxySessionRequests } from "../../api/backend";
import type { ProxySessionHeaders, ProxySessionRequest } from "../../types";
import { useRequestBody } from "./useRequestDetails";
import { useRequestHeaders } from "./useRequestHeaders";
import { useSessionRows } from "./useSessionRows";

vi.mock("../../api/backend", () => ({
  loadProxySessionHeaders: vi.fn(),
  loadProxySessionRequests: vi.fn(),
}));

const read = vi.fn<() => Promise<string[]>>();
let root: Root;
let table: ReturnType<typeof useSessionRows<string>>;

function Probe({ revision }: { revision?: string }) {
  table = useSessionRows(read, "failed", revision);
  return null;
}

const render = (active: boolean, revision?: string) => act(async () => {
  root.render(<StrictMode>
    <RetainedView active={active}><Probe revision={revision} /></RetainedView>
  </StrictMode>);
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  read.mockReset().mockResolvedValue(["initial"]);
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("keeps the previous rows through rapid navigation and waits for a stale poll before reloading", async () => {
  await render(false);
  expect(read).not.toHaveBeenCalled();
  await render(true);
  expect(read).toHaveBeenCalledOnce();
  let done!: (rows: string[]) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  await act(async () => vi.advanceTimersByTime(2_000));
  await render(false);
  await render(true);
  await render(false);
  await render(true);
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(read).toHaveBeenCalledTimes(2);
  expect(table.rows).toEqual(["initial"]);
  expect(table.loading).toBe(false);
  let resumed!: (rows: string[]) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { resumed = resolve; }));
  await act(async () => done([]));
  expect(read).toHaveBeenCalledTimes(3);
  expect(table.rows).toEqual(["initial"]);
  expect(table.loading).toBe(false);
  await act(async () => resumed(["new"]));
  expect(table.rows).toEqual(["new"]);
  await render(false);
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(read).toHaveBeenCalledTimes(3);
  await render(true);
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(read).toHaveBeenCalledTimes(5);
});

it("keeps the list usable when leaving during a manual refresh", async () => {
  await render(true);
  let done!: (rows: string[]) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { done = resolve; }));
  await act(async () => table.refresh());
  expect(table.loading).toBe(true);
  await render(false);
  await render(true);
  expect(table.loading).toBe(false);
  expect(table.rows).toEqual(["initial"]);
  read.mockResolvedValueOnce(["latest"]);
  await act(async () => done([]));
  expect(table.rows).toEqual(["latest"]);
  expect(read).toHaveBeenCalledTimes(3);
});

it("skips unchanged idle histories and supports manual refresh after returning", async () => {
  await render(true, "1/100");
  await render(false, "1/100");
  await render(true, "1/100");
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(read).toHaveBeenCalledOnce();
  read.mockResolvedValueOnce(["manual"]);
  await act(async () => table.refresh());
  expect(table.rows).toEqual(["manual"]);
  await render(false, "1/100");
  read.mockResolvedValueOnce(["updated"]);
  await render(true, "2/101");
  expect(read).toHaveBeenCalledTimes(3);
  expect(table.rows).toEqual(["updated"]);
});

const translate = (key: string) => key;
const streaming: ProxySessionRequest = {
  id: 67, startedAt: 1,
  http: { method: "POST", path: "/", requestHeaders: [], responseHeaders: [], headerRevision: 1 },
};
const completed = { ...streaming, responseTimeMs: 1500, http: { ...streaming.http!, headerRevision: 2 } };

it("defers queued header and final body reads until the user returns, then reuses the results", async () => {
  let finishHeaders!: (value: ProxySessionHeaders) => void;
  let finishBody!: (value: ProxySessionRequest[]) => void;
  const headers = vi.mocked(loadProxySessionHeaders)
    .mockImplementationOnce(() => new Promise(resolve => { finishHeaders = resolve; }))
    .mockResolvedValue({ requestHeaders: [], responseHeaders: [["Server", "latest"]], upstream: [] });
  const requests = vi.mocked(loadProxySessionRequests)
    .mockImplementationOnce(() => new Promise(resolve => { finishBody = resolve; }))
    .mockResolvedValue([{ ...completed, response: "complete" }]);
  let server: string | undefined;
  let response: string | null | undefined;
  function Details({ request }: { request: ProxySessionRequest }) {
    server = useRequestHeaders("session", request).details?.responseHeaders[0]?.[1];
    response = useRequestBody("session", request, translate).body?.response;
    return null;
  }
  const show = (active: boolean, request: ProxySessionRequest = completed) => act(async () => {
    root.render(<RetainedView active={active}><Details request={request} /></RetainedView>);
  });
  await show(true, streaming);
  await show(true);
  await show(false);
  await act(async () => {
    finishHeaders({ requestHeaders: [], responseHeaders: [["Server", "early"]], upstream: [] });
    finishBody([{ ...streaming, response: "partial" }]);
  });
  expect(headers).toHaveBeenCalledOnce();
  expect(requests).toHaveBeenCalledOnce();
  expect(server).toBeUndefined();
  expect(response).toBeUndefined();
  await show(true);
  expect(server).toBe("latest");
  expect(response).toBe("complete");
  await show(false);
  await show(true);
  expect(headers).toHaveBeenCalledTimes(2);
  expect(requests).toHaveBeenCalledTimes(2);
});
