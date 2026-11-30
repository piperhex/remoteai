// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Menu } from "@tauri-apps/api/menu";
import { ImagePreview } from "../../../../../shared/conversation/ImagePreview";
import { EMPTY_IMAGE } from "../../../../../shared/chat/ImageGallery";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/menu", () => ({ Menu: { new: vi.fn() } }));
const original = "data:image/png;base64,b3JpZ2luYWw=";
const thumbnail = "data:image/png;base64,dGh1bWI=";
const popup = vi.fn().mockResolvedValue(undefined);
const release = vi.fn().mockResolvedValue(undefined);
let items: { text: string; action: () => void }[];
let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.clearAllMocks();
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(32);
  vi.spyOn(HTMLImageElement.prototype, 'currentSrc', 'get').mockImplementation(function (this: HTMLImageElement) {
    return this.src;
  });
  vi.mocked(isTauri).mockReturnValue(true);
  vi.mocked(invoke).mockResolvedValue({ completed: true });
  vi.mocked(Menu.new).mockImplementation(async (options) => {
    items = options?.items as typeof items;
    return { popup, close: release } as unknown as Menu;
  });
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(load = async () => original, preview = thumbnail) {
  await act(async () => root.render(<ImagePreview thumbnail={preview} description="截图"
    load={load} close={() => {}} />));
}

async function openMenu() {
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 120, clientY: 90 });
  await act(async () => { container.querySelector(".cs-image-stage")?.dispatchEvent(event); });
  return event;
}

it("opens a native menu at the pointer and copies original image bytes", async () => {
  await render();
  expect((await openMenu()).defaultPrevented).toBe(true);
  expect(items.map((item) => item.text)).toEqual(["复制图片", "另存为…"]);
  expect(popup).toHaveBeenCalledWith(expect.objectContaining({ x: 120, y: 90 }));
  await act(async () => items[0].action());
  expect(invoke).toHaveBeenCalledWith("codex_gui_image_action", {
    request: { source: original, action: "copy" },
  });
  expect(container.textContent).toContain("图片已复制");
  await openMenu();
  expect(Menu.new).toHaveBeenCalledTimes(1);
  await act(async () => root.render(null));
  expect(release).toHaveBeenCalledOnce();
});

it("saves the original, handles cancellation quietly, and reports failures without internal details", async () => {
  await render();
  await openMenu();
  await act(async () => items[1].action());
  expect(invoke).toHaveBeenLastCalledWith("codex_gui_image_action", {
    request: { source: original, action: "saveAs" },
  });
  expect(container.textContent).toContain("图片已保存");
  vi.mocked(invoke).mockResolvedValueOnce({ completed: false });
  await act(async () => items[1].action());
  expect(container.textContent).not.toContain("图片已保存");
  vi.mocked(invoke).mockRejectedValueOnce(new Error("private path"));
  await act(async () => items[0].action());
  expect(container.textContent).toContain("图片未能复制，请重试。");
  expect(container.textContent).not.toContain("private path");
});

it("does not start overlapping actions while copying or saving", async () => {
  let finish: (value: { completed: boolean }) => void = () => {};
  vi.mocked(invoke).mockReturnValue(new Promise((resolve) => { finish = resolve; }));
  await render();
  await openMenu();
  await act(async () => { items[0].action(); items[1].action(); });
  await openMenu();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(popup).toHaveBeenCalledTimes(1);
  await act(async () => finish({ completed: true }));
});

it("copies the thumbnail while the original loads or after it fails, then copies the retried original", async () => {
  let fail: (reason: Error) => void = () => {};
  const load = vi.fn().mockImplementationOnce(() => new Promise((_, reject) => { fail = reject; }))
    .mockResolvedValue(original);
  await render(load);
  expect(container.querySelector('.cs-image-original')).toBeNull();
  await openMenu();
  expect(items.map(item => item.text)).toEqual(["复制图片"]);
  await act(async () => items[0].action());
  expect(invoke).toHaveBeenLastCalledWith("codex_gui_image_action", { request: { source: thumbnail, action: "copy" } });
  await act(async () => fail(new Error("missing")));
  await openMenu();
  await act(async () => items[0].action());
  expect(invoke).toHaveBeenLastCalledWith("codex_gui_image_action", { request: { source: thumbnail, action: "copy" } });
  expect(load).toHaveBeenCalledOnce();
  await act(async () => container.querySelector<HTMLButtonElement>('.cs-image-original')!.click());
  expect(load).toHaveBeenCalledTimes(2);
  expect(container.querySelector('dialog img')?.getAttribute('src')).toBe(original);
  await act(async () => items[0].action());
  expect(invoke).toHaveBeenLastCalledWith("codex_gui_image_action", { request: { source: original, action: "copy" } });
  await openMenu();
  expect(items.map(item => item.text)).toEqual(["复制图片", "另存为…"]);
});

it("never offers a copy of the gallery placeholder or an undecoded image", async () => {
  const load = () => new Promise<string>(() => {});
  await render(load, EMPTY_IMAGE);
  await openMenu();
  vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(0);
  await render(load);
  await openMenu();
  expect(Menu.new).not.toHaveBeenCalled();
});

it("does not capture right-button drags and offers browser copy and download for local image bytes", async () => {
  await render();
  const stage = container.querySelector(".cs-image-stage") as HTMLDivElement;
  const capture = vi.fn();
  stage.setPointerCapture = capture;
  await act(async () => { stage.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 2 })); });
  expect(capture).not.toHaveBeenCalled();
  vi.mocked(isTauri).mockReturnValue(false);
  await render();
  expect((await openMenu()).defaultPrevented).toBe(true);
  expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent))
    .toEqual(['复制图片', '下载图片']);
  expect(Menu.new).not.toHaveBeenCalled();
});

it('preserves native browser actions for externally hosted images without invoking desktop actions', async () => {
  vi.mocked(isTauri).mockReturnValue(false);
  const external = 'https://images.example.invalid/picture.png';
  await render(async () => external, external);
  expect((await openMenu()).defaultPrevented).toBe(false);
  expect(Menu.new).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});
