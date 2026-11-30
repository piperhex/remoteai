// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { copyText } from "../../../../shared/clipboard";

const originalExecCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
afterEach(() => {
  document.body.innerHTML = ""; vi.restoreAllMocks(); vi.unstubAllGlobals();
  if (originalExecCommand) Object.defineProperty(document, 'execCommand', originalExecCommand);
  else Reflect.deleteProperty(document, 'execCommand');
});

it("uses the browser clipboard when available", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  await copyText("selected-key");
  expect(writeText).toHaveBeenCalledWith("selected-key");
  expect(document.querySelector("textarea")).toBeNull();
});

it('preserves an editor native copy handler before attempting text-only clipboard access', async () => {
  const writeText = vi.fn(); vi.stubGlobal('navigator', { clipboard: { writeText } });
  const nativeCopy = vi.fn(() => true);
  Object.defineProperty(document, 'execCommand', { configurable: true, value: nativeCopy });
  await copyText('editor text', { preserveSelection: true });
  expect(nativeCopy).toHaveBeenCalledExactlyOnceWith('copy');
  expect(writeText).not.toHaveBeenCalled();
  expect(document.querySelector('textarea')).toBeNull();
});

it.each(['rejected', 'unsupported'])('falls back when native editor copy is %s', async outcome => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  Object.defineProperty(document, 'execCommand', { configurable: true, value: vi.fn(() => {
    if (outcome === 'unsupported') throw new Error('Unsupported');
    return false;
  }) });
  await copyText('editor text', { preserveSelection: true });
  expect(writeText).toHaveBeenCalledExactlyOnceWith('editor text');
});

it.each([false, true])("copies on HTTP or after Clipboard API rejection (%s)", async (rejected) => {
  vi.stubGlobal("navigator", rejected
    ? { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("Denied")) } } : {});
  document.body.innerHTML = '<button>Copy</button>';
  const button = document.querySelector("button")!;
  button.focus();
  const copy = vi.fn(() => {
    expect(document.querySelector("textarea")?.value).toBe("selected-key");
    return true;
  });
  Object.defineProperty(document, "execCommand", { configurable: true, value: copy });
  await copyText("selected-key");
  expect(copy).toHaveBeenCalledWith("copy");
  expect(document.querySelector("textarea")).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("reports failed copying and removes the temporary secret", async () => {
  vi.stubGlobal("navigator", {});
  Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => false) });
  await expect(copyText("selected-key")).rejects.toThrow("clipboard-copy-unavailable");
  expect(document.querySelector("textarea")).toBeNull();
});

it("copies inside an open dialog without placing the field in the inert document", async () => {
  vi.stubGlobal("navigator", {});
  document.body.innerHTML = '<dialog open><button>Copy</button></dialog>';
  document.querySelector("button")!.focus();
  Object.defineProperty(document, "execCommand", { configurable: true, value: vi.fn(() => {
    expect(document.querySelector("dialog textarea")?.textContent).toBe("");
    expect(document.querySelector("dialog textarea")).not.toBeNull();
    return true;
  }) });
  await copyText("modal secret");
  expect(document.querySelector("textarea")).toBeNull();
});
