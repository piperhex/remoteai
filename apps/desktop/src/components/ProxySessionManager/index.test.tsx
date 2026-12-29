// @vitest-environment jsdom
import { act, useState } from "react";
import { ConfigProvider } from "antd";
import { EditorView } from "@codemirror/view";
import { foldEffect, foldedRanges } from "@codemirror/language";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { loadProxySessionHeaders, loadProxySessionRequests, loadProxySessions } from "../../api/backend";
import { uiText } from "../../../../../shared/localization/uiText";
import { RetainedView } from "../../../../../shared/RetainedView";
import { listErrorLogs } from "../../api/errorLogs";
import type { ProxySession, ProxySessionHeaders, ProxySessionRequest } from "../../types";
import { LogDiagnosticsPage, type LogDiagnosticsTab } from "../../pages/LogDiagnosticsPage";
import { DashboardNavigation, type DashboardPage } from "../dashboard/DashboardNavigation";

import { updates } from "../../remoteChat/toolFeed.fixture";

vi.mock("../../api/guiToolUpdates", async () => ({
  watchLocalGuiTool: (await import("../../remoteChat/toolFeed.fixture")).initialAndUpdates,
}));

// This complete navigation/subscription lifecycle renders several real tables. Keep
// its pending-request assertions, allowing for jsdom's rendering cost on CI.
const SESSION_FLOW_TIMEOUT_MS = 10_000;

vi.mock("../../api/backend", () => ({
  isDesktopApp: true, hasLocalBackend: true, isHostedWebApp: false,
  loadProxySessions: vi.fn(),
  loadProxySessionHeaders: vi.fn(),
  loadProxySessionRequests: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../../../../shared/platform/localBackend', async () => await import('../../api/backend'));

vi.mock("../../api/errorLogs", () => ({
  listErrorLogs: vi.fn().mockResolvedValue({ entries: [], hasMore: false, total: 0, page: 1, snapshotId: null }),
  clearErrorLogs: vi.fn(),
}));

const session: ProxySession = {
  id: "gui-thread", client: "codex_switch_gui", connectedAt: 1, lastSeenAt: 1,
  activeRequests: 1, requestCount: 1, totalTokens: 0, inputTokens: 0,
  outputTokens: 0, reasoningTokens: 0, cachedTokens: 0,
};
let root: Root;
let container: HTMLDivElement;
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")]
  .find((entry) => entry.textContent === label)!;
const translate = (key: string) => key;
const exportLogs = vi.fn();
const openCleanup = vi.fn();
const tab = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')]
  .find((entry) => entry.textContent === label)!;

const logOption = (label: string) => [...container.querySelectorAll<HTMLInputElement>('input[name="log-view"]')]
  .find(input => input.parentElement?.textContent === label)!;

async function openProxySessions() {
  await act(async () => button("logDiagnostics.title").click());
  await act(async () => logOption("nav.proxySessions").click());
}

function Fixture() {
  const [page, setPage] = useState<DashboardPage>("accounts");
  const [activeTab, setActiveTab] = useState<LogDiagnosticsTab>("errorLogs");
  return <ConfigProvider theme={{ token: { motion: false } }}>
    <DashboardNavigation page={page} onPageChange={setPage} t={translate}
      variant="sidebar" pinned={["logDiagnostics"]} />
    <RetainedView active={page === "logDiagnostics"}>
      <LogDiagnosticsPage activeTab={activeTab} onTabChange={setActiveTab} language="zh" t={translate}
        onExportLogs={exportLogs} exportingLogs={false} onOpenCleanup={openCleanup} />
    </RetainedView>
  </ConfigProvider>;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addListener() {}, removeListener() {} })));
  const getComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation((element) => getComputedStyle(element));
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("opens proxy logs inline and allows navigation while a manual refresh remains pending", async () => {
  const load = vi.mocked(loadProxySessions).mockResolvedValue([session]);
  await act(async () => root.render(<Fixture />));
  expect(load).not.toHaveBeenCalled();
  expect(button("nav.proxySessions")).toBeUndefined();
  await openProxySessions();
  expect(button("logDiagnostics.title").getAttribute("aria-current")).toBe("page");
  expect(logOption("nav.proxySessions").checked).toBe(true);
  expect(container.querySelector("table")).not.toBeNull();
  expect(container.querySelector('[role="switch"]')).toBeNull();
  await act(async () => button(uiText("client.cleanup.title")).click());
  expect(openCleanup).toHaveBeenCalledOnce();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector(".ant-modal-mask")).toBeNull();
  expect(document.body.textContent).toContain("providers.proxy.sessionsConversationUnknown");

  await act(async () => updates.push("proxySessions", [{ ...session, title: "GUI 对话名称" }]));
  expect(document.querySelector('strong[title="GUI 对话名称"]')).not.toBeNull();

  let completeRefresh: (sessions: ProxySession[]) => void = () => {};
  load.mockImplementationOnce(() => new Promise((resolve) => { completeRefresh = resolve; }));
  await act(async () => button("providers.proxy.sessionsRefresh").click());
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => logOption("errorLogs.title").click());
  expect(logOption("errorLogs.title").checked).toBe(true);
  expect(container.querySelector('section[aria-label="providers.proxy.sessionsTitle"]')).toBeNull();
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(load).toHaveBeenCalledTimes(2);
  const table = container.querySelector("table")!;
  await act(async () => button("nav.accounts").click());
  expect(table.isConnected).toBe(true);
  expect(table.closest("[hidden]")).not.toBeNull();
  await act(async () => completeRefresh([{ ...session, title: "GUI 对话名称" }]));
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(load).toHaveBeenCalledTimes(2);
  load.mockResolvedValueOnce([{ ...session, title: "新对话名称" }]);
  await openProxySessions();
  expect(load).toHaveBeenCalledTimes(3);
  expect(document.querySelector('strong[title="新对话名称"]')).not.toBeNull();
}, SESSION_FLOW_TIMEOUT_MS);

it("stops request detail updates when switching log views", async () => {
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  const loadDetails = vi.mocked(loadProxySessionRequests).mockResolvedValue([]);
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  expect(loadDetails).toHaveBeenCalledExactlyOnceWith(session.id, "summary");
  let completeRefresh: (requests: []) => void = () => {};
  loadDetails.mockImplementationOnce(() => new Promise((resolve) => { completeRefresh = resolve; }));
  await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="providers.proxy.sessionsRefresh"]')!.click());
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(loadDetails).toHaveBeenCalledTimes(2);
  await act(async () => logOption("errorLogs.title").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  await act(async () => completeRefresh([]));
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(loadDetails).toHaveBeenCalledTimes(2);
});

const request: ProxySessionRequest = {
  id: 42, model: "test-model", startedAt: 1, serviceTier: "priority", reasoningEffort: "high",
  http: { path: "/v1/responses", method: "POST", clientAddress: "127.0.0.1:9876",
    requestHeaders: [["Content-Type", "application/json"]], responseHeaders: [] },
};

function tableHeaders(scope: Element) {
  return [...scope.querySelectorAll("thead th")].map((item) => item.textContent?.replace("providers.proxy.", ""));
}

it("reads unmasked fields only for the inspected request, including repeated and upstream fields", async () => {
  const pending = { ...request, http: { ...request.http!, headerRevision: 1 } };
  const completed: ProxySessionRequest = {
    ...pending, statusCode: 200, http: { ...pending.http, headerRevision: 4, protocol: "HTTP" },
  };
  const legacy = { ...request, id: 40, responseTimeMs: 10 };
  const headers: ProxySessionHeaders = {
    requestHeaders: [["Authorization", "Bearer fixture-client"], ["Cookie", "a=1; b=2"]],
    responseHeaders: [], upstream: [],
  };
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  vi.mocked(loadProxySessionRequests).mockResolvedValue([pending, legacy]);
  const read = vi.mocked(loadProxySessionHeaders).mockResolvedValueOnce(headers).mockResolvedValue({
    ...headers, responseHeaders: [["Transfer-Encoding", "chunked"]],
    upstream: [
      { statusCode: 307, requestHeaders: [["X-Key", "first"]], responseHeaders: [["Location", "/next"]] },
      { statusCode: 200, requestHeaders: [["X-Key", "second"]],
        responseHeaders: [["Set-Cookie", "a=one"], ["Set-Cookie", "b=two"], ["X-Data", "<script>test</script>"]] },
    ],
  });
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  expect(read).not.toHaveBeenCalled();
  await act(async () => button("#42").click());
  expect(read).toHaveBeenCalledExactlyOnceWith(session.id, 42);
  const panel = container.querySelector("aside")!;
  expect(panel.textContent).toContain("Bearer fixture-client");
  expect(panel.textContent).toContain("a=1; b=2");
  await act(async () => vi.advanceTimersByTime(2_000));
  expect(read).toHaveBeenCalledTimes(1);
  await act(async () => updates.push("proxyRequests", [completed, legacy]));
  expect(read).toHaveBeenCalledTimes(2);
  const cookies = [...panel.querySelectorAll("dt")].filter(item => item.textContent === "Set-Cookie");
  expect(cookies.map(item => item.nextElementSibling?.textContent)).toEqual(["a=one", "b=two"]);
  expect(panel.textContent).toContain("providers.proxy.sessionsRequestUpstreamProtocolHTTP");
  expect(panel.textContent).toContain("chunked");
  expect(panel.textContent).toContain("providers.proxy.sessionsHttpUpstreamResponseHeaders#2");
  expect(panel.textContent).toContain("<script>test</script>");
  expect(panel.querySelector("script")).toBeNull();
  await act(async () => button("#40").click());
  expect(read).toHaveBeenCalledTimes(2);
  expect(panel.textContent).toContain("providers.proxy.sessionsHttpLegacyHeaders");
  expect(panel.textContent).toContain("application/json");
  expect(panel.textContent).not.toContain("Bearer fixture-client");
}, SESSION_FLOW_TIMEOUT_MS);

it("ignores late header reads and retries failed reads without displaying internal errors", async () => {
  const first = { ...request, http: { ...request.http!, headerRevision: 1 } };
  const second = { ...first, id: 41 };
  let release!: (value: ProxySessionHeaders) => void;
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  vi.mocked(loadProxySessionRequests).mockResolvedValue([first, second]);
  const read = vi.mocked(loadProxySessionHeaders)
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockRejectedValueOnce(new Error("private failure"))
    .mockResolvedValueOnce({ requestHeaders: [["Cookie", "selected"]], responseHeaders: [], upstream: [] });
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => button("#42").click());
  await act(async () => button("#41").click());
  await act(async () => release({ requestHeaders: [["Cookie", "late value"]], responseHeaders: [], upstream: [] }));
  const panel = container.querySelector("aside")!;
  expect(panel.textContent).not.toContain("private failure");
  expect(panel.textContent).toContain("providers.proxy.sessionsHttpHeadersUnavailable");
  await act(async () => panel.querySelector<HTMLButtonElement>(".ant-alert button")!.click());
  expect(read).toHaveBeenLastCalledWith(session.id, 41);
  expect(panel.textContent).not.toContain("late value");
  expect(panel.textContent).toContain("selected");
}, SESSION_FLOW_TIMEOUT_MS);

it("coalesces intermediate revisions while a header read is still pending", async () => {
  const revision = (headerRevision: number) => ({ ...request, http: { ...request.http!, headerRevision } });
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  vi.mocked(loadProxySessionRequests).mockResolvedValue([revision(1)]);
  let release!: (value: ProxySessionHeaders) => void;
  const read = vi.mocked(loadProxySessionHeaders)
    .mockImplementationOnce(() => new Promise(resolve => { release = resolve; }))
    .mockResolvedValue({ requestHeaders: [], responseHeaders: [["Server", "latest"]], upstream: [] });
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => button("#42").click());
  for (const update of [2, 3, 4]) {
    await act(async () => updates.push("proxyRequests", [revision(update)]));
    expect(read).toHaveBeenCalledTimes(1);
  }
  await act(async () => release({ requestHeaders: [["Cookie", "stale"]], responseHeaders: [], upstream: [] }));
  expect(read).toHaveBeenCalledTimes(2);
  expect(container.querySelector("aside")!.textContent).toContain("latest");
  expect(container.querySelector("aside")!.textContent).not.toContain("stale");
}, SESSION_FLOW_TIMEOUT_MS);

it("keeps the selected request live and restores the user's columns after closing both panes", async () => {
  const key = "codex-switch:proxy-session-hidden-columns";
  localStorage.setItem(key, JSON.stringify(["conversation", "context"]));
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  const legacy = { id: 41, startedAt: 1, responseTimeMs: 505, response: "earlier response" };
  vi.mocked(loadProxySessionRequests).mockResolvedValue([request, legacy]);
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  const before = tableHeaders(container);
  expect(before).not.toContain("sessionsConversation");
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  const panel = container.querySelector("aside")!;
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(tableHeaders(container.querySelector(".ant-table")!)).toEqual(["sessionsConversation", "sessionsActivity"]);
  expect(tableHeaders(panel)).toEqual([
    "sessionsRequestNumber", "sessionsRequestStartedAt", "sessionsRequestStatusCode", "sessionsRequestProtocol",
    "sessionsRequestModel", "sessionsRequestSpeed", "sessionsRequestReasoning", "sessionsRequestFirstResponseTime",
    "sessionsRequestFirstTokenTime", "sessionsRequestResponseTime", "sessionsRequestTokens",
  ]);
  expect(panel.querySelector("tbody tr:first-child td:nth-child(3)")?.textContent).toContain("sessionsRequestPending");
  expect(panel.querySelector("tbody tr:last-child td:nth-child(3)")?.textContent).toBe("—");
  await act(async () => panel.querySelector<HTMLElement>("tbody tr td:nth-child(4)")!.click());
  expect(tableHeaders(panel)).toEqual(["sessionsRequestNumber"]);
  expect(panel.textContent).toContain("/v1/responses");
  await act(async () => tab("providers.proxy.sessionsRequestResponse").click());
  expect(panel.textContent).toContain("providers.proxy.conversationResponsePending");
  const finished = { ...request, responseTimeMs: 3400, statusCode: 429, response: "partial <script>1</script>" };
  vi.mocked(loadProxySessionRequests).mockResolvedValueOnce([finished]);
  await act(async () => updates.push("proxyRequests", [{ ...request, id: 43 }, { ...finished, response: undefined }, legacy]));
  expect(loadProxySessionRequests).toHaveBeenLastCalledWith(session.id, { request: finished.id });
  expect(panel.querySelector("pre")?.textContent).toBe(finished.response);
  expect(panel.querySelector("script")).toBeNull();
  await act(async () => button("#41").click());
  expect(panel.querySelector("pre")?.textContent).toBe(legacy.response);
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(tableHeaders(panel)).toHaveLength(11);
  expect(panel.textContent).toContain("429");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  expect(container.querySelector("aside")).toBeNull();
  expect(tableHeaders(container)).toEqual(before);
  expect(localStorage.getItem(key)).toBe(JSON.stringify(["conversation", "context"]));
}, SESSION_FLOW_TIMEOUT_MS);

it("discards late results when switching sessions with the same request number", async () => {
  const other = { ...session, id: "other", lastSeenAt: 0 };
  vi.mocked(loadProxySessions).mockResolvedValue([session, other]);
  let release: (requests: ProxySessionRequest[]) => void = () => {};
  const details = vi.mocked(loadProxySessionRequests).mockResolvedValue([{ ...request, model: "second-model" }])
    .mockImplementationOnce(() => new Promise((resolve) => { release = resolve; }));
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => container.querySelector<HTMLElement>(".ant-table-row:last-child td")!.click());
  expect(details).toHaveBeenLastCalledWith(other.id, "summary");
  await act(async () => release([request]));
  expect(container.querySelector("aside")?.textContent).toContain("second-model");
  expect(container.querySelector("aside")?.textContent).not.toContain("test-model");
});

it("keeps keyboard navigation in the active panel and lets visible overlays handle Escape first", async () => {
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  vi.mocked(loadProxySessionRequests).mockResolvedValue([
    { ...request, statusCode: 200, statusText: "OK" },
    { ...request, id: 41, statusCode: 502, statusText: "Bad Gateway", responseTimeMs: 512 },
  ]);
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => button("#42").click());
  const key = (name: string) => act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true }));
  });
  await key("ArrowDown");
  expect(document.activeElement).toBe(button("#41"));
  expect(container.textContent).toContain("502 Bad Gateway");
  const dialog = document.createElement("aside");
  dialog.setAttribute("role", "dialog");
  Object.defineProperty(dialog, "getClientRects", { value: () => [new DOMRect()] });
  container.append(dialog);
  await key("Escape");
  expect(container.textContent).toContain("502 Bad Gateway");
  dialog.style.visibility = "hidden";
  await key("Escape");
  expect(container.textContent).not.toContain("502 Bad Gateway");
  expect(document.activeElement).toBe(button("#41"));
  await key("Escape");
  expect(container.querySelector("section aside")).toBeNull();
  expect(document.activeElement).toBe(button("providers.proxy.sessionsRequestDetails"));
}, SESSION_FLOW_TIMEOUT_MS);

it("only loads the current body on demand and ignores late bodies and unchanged idle sessions", async () => {
  vi.mocked(loadProxySessions).mockResolvedValue([{ ...session, activeRequests: 0 }]);
  const first = { ...request, responseTimeMs: 100 };
  const second = { ...first, id: 41 };
  let finish!: (rows: ProxySessionRequest[]) => void;
  const details = vi.mocked(loadProxySessionRequests).mockImplementation(async (_id, view) => {
    if (view === "summary") return [first, second];
    if (view?.request === first.id) return new Promise<ProxySessionRequest[]>(resolve => { finish = resolve; });
    return [{ ...second, response: "second body" }];
  });
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => button("#42").click());
  await act(async () => vi.advanceTimersByTime(6_000));
  expect(details).toHaveBeenCalledExactlyOnceWith(session.id, "summary");
  await act(async () => tab("providers.proxy.sessionsRequestResponse").click());
  expect(details).toHaveBeenLastCalledWith(session.id, { request: 42 });
  await act(async () => button("#41").click());
  expect(details).toHaveBeenLastCalledWith(session.id, { request: 41 });
  await act(async () => finish([{ ...first, response: "late first body" }]));
  expect(container.querySelector("aside pre")?.textContent).toBe("second body");
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(details).toHaveBeenCalledTimes(3);
}, SESSION_FLOW_TIMEOUT_MS);

it("previews message text while keeping captured input and output available separately", async () => {
  const input = "A long question ".repeat(1_000) + "🌞";
  const output = "A long answer ".repeat(1_000) + "🌙";
  const conversation = JSON.stringify([{ role: "user", content: [{ type: "input_text", text: input }] }]);
  const response = JSON.stringify({ output: [{ content: [{ type: "output_text", text: output }] }] });
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  vi.mocked(loadProxySessionRequests).mockResolvedValue([{ ...request, conversation, response,
    firstResponseTimeMs: 202, firstTokenTimeMs: 410, responseTimeMs: 1320, totalTokens: 185 }]);
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => button("#42").click());
  const content = () => [...container.querySelectorAll("aside pre")].map((element) => element.textContent);
  const showRaw = async () => {
    const editor = container.querySelector("aside .cm-content")!;
    expect(editor.getAttribute("aria-readonly")).toBe("true");
    expect(container.querySelector("aside .cm-foldGutter")).not.toBeNull();
    const plain = [...container.querySelectorAll<HTMLLabelElement>("aside label")]
      .find(item => item.textContent === "providers.proxy.sessionsRequestPlainMode");
    await act(async () => plain!.click());
  };
  await act(async () => tab("providers.proxy.sessionsRequestPayload").click());
  await showRaw();
  expect(content()).toEqual([conversation]);
  await act(async () => tab("providers.proxy.sessionsRequestPreview").click());
  expect(content()).toEqual([input, output]);
  await act(async () => tab("providers.proxy.sessionsRequestResponse").click());
  await showRaw();
  expect(content()).toEqual([response]);
  await act(async () => tab("providers.proxy.sessionsRequestTiming").click());
  const timing = container.querySelector("aside")!.textContent;
  for (const value of ["202 ms", "410 ms", "1.3 s", "185"]) expect(timing).toContain(value);
}, SESSION_FLOW_TIMEOUT_MS);

function enterQuery(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

it("reveals folded JSON matches and keeps the search position when switching to captured text", async () => {
  const response = '{"first":{"tag":"Alpha"},"second":["ALPHA","<script>"]}';
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  const load = vi.mocked(loadProxySessionRequests).mockResolvedValue([{ ...request, response, responseTimeMs: 22 }]);
  await act(async () => root.render(<Fixture />));
  await openProxySessions();
  await act(async () => button("providers.proxy.sessionsRequestDetails").click());
  await act(async () => button("#42").click());
  await act(async () => tab("providers.proxy.sessionsRequestResponse").click());
  const panel = container.querySelector("aside")!;
  const input = panel.querySelector<HTMLInputElement>("input[type=text]")!;
  const editor = EditorView.findFromDOM(panel.querySelector(".cm-content")!)!;
  const end = editor.state.doc.length - 1;
  await act(async () => editor.dispatch({ effects: foldEffect.of({ from: 1, to: end }) }));
  expect(foldedRanges(editor.state).size).toBe(1);
  const hidden = document.createElement("aside");
  hidden.setAttribute("role", "dialog");
  hidden.hidden = true;
  container.append(hidden);
  await act(async () => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true }));
  });
  expect(document.activeElement).toBe(input);
  await act(async () => enterQuery(input, "alpha"));
  expect(foldedRanges(editor.state).size).toBe(0);
  const active = () => panel.querySelector('mark[aria-current="true"]')?.textContent;
  expect(active()).toBe("Alpha");
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, shiftKey: true }));
  });
  expect(active()).toBe("ALPHA");
  const plain = [...panel.querySelectorAll("label")].find(item =>
    item.textContent === "providers.proxy.sessionsRequestPlainMode")!;
  await act(async () => plain.click());
  expect(active()).toBe("ALPHA");
  expect(panel.querySelector("pre")!.textContent).toBe(response);
  expect(panel.querySelector("script")).toBeNull();
  await act(async () => enterQuery(input, "[?"));
  expect(panel.querySelector('[role="status"]')?.textContent).toBe("0 / 0");
  expect(panel.querySelector<HTMLButtonElement>('[aria-label="providers.proxy.sessionsRequestNextMatch"]')
    ?.disabled).toBe(true);
  await act(async () => { input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  expect(input.value).toBe("");
  expect(panel.querySelector("pre")?.textContent).toBe(response);
  expect(load).toHaveBeenCalledTimes(2);
}, SESSION_FLOW_TIMEOUT_MS);

it("opens error logs by default and stops their updates when switching log views during a request", async () => {
  const load = vi.mocked(listErrorLogs)
    .mockResolvedValue({ entries: [], hasMore: false, total: 0, page: 1, snapshotId: null });
  vi.mocked(loadProxySessions).mockResolvedValue([session]);
  await act(async () => root.render(<Fixture />));
  await act(async () => button("logDiagnostics.title").click());
  expect(logOption("errorLogs.title").checked).toBe(true);
  expect(load).toHaveBeenCalledTimes(1);
  expect(loadProxySessions).not.toHaveBeenCalled();
  await act(async () => button("settings.logs.export").click());
  expect(exportLogs).toHaveBeenCalledOnce();

  let completeRefresh: (page: Awaited<ReturnType<typeof listErrorLogs>>) => void = () => {};
  load.mockImplementationOnce(() => new Promise((resolve) => { completeRefresh = resolve; }));
  await act(async () => button("errorLogs.refresh").click());
  expect(load).toHaveBeenCalledTimes(2);
  await act(async () => logOption("nav.proxySessions").click());
  expect(logOption("nav.proxySessions").checked).toBe(true);
  expect(button("settings.logs.export")).toBeUndefined();
  await act(async () => completeRefresh({ entries: [], hasMore: false, total: 0, page: 1, snapshotId: null }));
  await act(async () => vi.advanceTimersByTime(4_000));
  expect(load).toHaveBeenCalledTimes(2);

  await act(async () => logOption("errorLogs.title").click());
  expect(load).toHaveBeenCalledTimes(3);
});

it("keeps the selected raw log record readable while new logs arrive", async () => {
  const entry = { id: 7, createdAt: "2026-10-22T01:02:03Z", source: "proxy" as const,
    message: "upstream failed: <script>test</script>", statusCode: 502 };
  const page = { entries: [entry], hasMore: false, total: 1, page: 1, snapshotId: 7 };
  vi.mocked(listErrorLogs).mockResolvedValue(page);
  await act(async () => root.render(<Fixture />));
  await act(async () => button("logDiagnostics.title").click());
  await act(async () => button("errorLogs.view").click());
  expect(JSON.parse(document.querySelector('[role="dialog"] pre')!.textContent!)).toEqual(entry);
  expect(document.querySelector('[role="dialog"] script')).toBeNull();
  await act(async () => updates.push("errorLogs", { ...page, entries: [{ ...entry, id: 8, message: "new failure" }], snapshotId: 8 }));
  expect(container.textContent).toContain("new failure");
  expect(JSON.parse(document.querySelector('[role="dialog"] pre')!.textContent!)).toEqual(entry);
  await act(async () => button("errorLogs.close").click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});
