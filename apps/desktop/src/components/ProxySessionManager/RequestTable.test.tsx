// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RequestTable } from "./RequestTable";

const height = 29.375;
const requests = Array.from({ length: 500 }, (_, i) => ({
  id: 2000 - 3 * i, startedAt: 10, statusCode: 200, responseTimeMs: 500,
}));
const translate = (key: string) => key;
const select = vi.fn();
let container: HTMLDivElement;
let root: Root;
let resize: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    constructor(measure: () => void) { resize = measure; }
    observe() {}
    disconnect() {}
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  select.mockClear();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(rows = requests, selectedId?: number) {
  act(() => root.render(<RequestTable requests={rows} selectedId={selectedId} t={translate} onSelect={select} />));
}

function measure() {
  const table = container.querySelector("table")!;
  const viewport = table.parentElement!;
  Object.defineProperties(viewport, {
    clientHeight: { value: 300 },
    scrollHeight: { get: () => Math.round(Number(table.getAttribute("aria-rowcount")) * height) },
  });
  table.tHead!.getBoundingClientRect = () => new DOMRect(0, 0, 400, height);
  act(() => resize());
  return viewport;
}

function scroll(viewport: HTMLElement, top: number) {
  viewport.scrollTop = top;
  act(() => { viewport.dispatchEvent(new Event("scroll")); });
}

const button = (id: number) => container.querySelector<HTMLButtonElement>(`button[data-request-id="${id}"]`);

it("limits the initial mount even before measurement and preserves a fractional offset on live inserts", () => {
  render();
  const mounted = () => container.querySelectorAll("tbody tr").length;
  expect(mounted()).toBeLessThan(20);
  const viewport = measure();
  const top = 200 * height + 3;
  scroll(viewport, top);
  expect(mounted()).toBeLessThan(30);
  expect(button(2000)).toBeNull();
  const anchor = button(1400)!;
  expect(anchor.closest("tr")?.getAttribute("aria-rowindex")).toBe("202");
  const next = [{ ...requests[0], id: 2010 }, ...requests.slice(0, -1)];
  render(next);
  expect(viewport.scrollTop).toBe(top + height);
  expect(button(1400)).toBe(anchor);
  expect(anchor.closest("tr")?.getAttribute("aria-rowindex")).toBe("203");
  scroll(viewport, 0);
  render([{ ...requests[0], id: 2020 }, ...next.slice(0, -1)]);
  expect(viewport.scrollTop).toBe(0);
  expect(button(2020)).not.toBeNull();
});

it("navigates by request order across gaps and restores a selection after its button unmounts", () => {
  render();
  const viewport = measure();
  render(requests, 1400);
  expect(document.activeElement).toBe(button(1400));
  act(() => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  expect(select).toHaveBeenCalledExactlyOnceWith(1397);
  scroll(viewport, 0);
  expect(button(1400)).toBeNull();
  render(requests);
  expect(document.activeElement).toBe(button(1400));
  expect(container.querySelectorAll("th")).toHaveLength(9);
});
