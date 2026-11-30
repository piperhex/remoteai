// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../../../shared/platform/localBackend", () => ({ hostedFetch: fetchMock }));
vi.mock("../../../../shared/localization/uiText", () => ({
  uiText: (key: string, values?: { size: number }) => values ? `${key}:${values.size}` : key,
}));
import {
  chooseBrowserArchiveImport, chooseBrowserTransferFile, downloadBrowserExport,
  MAX_JSON_IMPORT_BYTES, uploadBrowserFile,
} from "./browserFileTransfers";

afterEach(() => { vi.restoreAllMocks(); fetchMock.mockReset(); document.body.replaceChildren(); });

describe("browser file transfers", () => {
  it("cancel removes the picker and never uploads", async () => {
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      this.dispatchEvent(new Event("cancel"));
    });
    expect(await chooseBrowserArchiveImport()).toEqual({ status: "cancelled" });
    expect(document.querySelector("input")).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns the browser file without exposing its local path", async () => {
    const file = new File(["{}"], "account.json");
    vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
      Object.defineProperty(this, "files", { value: [file] });
      this.dispatchEvent(new Event("change"));
    });
    expect(await chooseBrowserTransferFile("auth")).toBe(file);
    expect(document.querySelector("input")).toBeNull();
  });

  it("uploads bytes through the shared authenticated fetch and forwards cancellation", async () => {
    const file = new File(["{}"], "secret.json");
    const signal = new AbortController().signal;
    fetchMock.mockResolvedValue({ ok: true, json: async () => "account-1" });
    expect(await uploadBrowserFile("auth", file, signal)).toBe("account-1");
    expect(fetchMock).toHaveBeenCalledWith("/__codex_switch__/files/import/auth", {
      method: "POST", body: file, signal, headers: { "Content-Type": "application/octet-stream" },
    });
  });

  it("rejects oversize files before sending bytes", async () => {
    const file = new File(["{}"], "large.json");
    Object.defineProperty(file, "size", { value: MAX_JSON_IMPORT_BYTES + 1 });
    await expect(uploadBrowserFile("account-json", file)).rejects.toThrow("fileTransferTooLarge:20");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("hides internal server errors and does not claim upload success", async () => {
    fetchMock.mockResolvedValue({ ok: false, status: 422 });
    await expect(uploadBrowserFile("auth", new File(["invalid"], "auth.json")))
      .rejects.toThrow("fileTransferFailed");
  });

  it("starts a native same-origin download without reading a Blob", async () => {
    const path = `/__codex_switch__/files/download/${"a".repeat(64)}/backup.cs`;
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect(this.getAttribute("href")).toBe(path);
      expect(this.download).toBe("backup.cs");
    });
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ downloadPath: path, filename: "backup.cs" }) });
    expect(await downloadBrowserExport("account-archive")).toEqual({ status: "exported", path: "backup.cs" });
    expect(click).toHaveBeenCalledOnce();
    expect(document.querySelector("a")).toBeNull();
  });

  it("rejects foreign or malformed download tickets", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    for (const downloadPath of ["https://other.test/secret", "//other.test/secret", "/__codex_switch__/files/../x"]) {
      fetchMock.mockResolvedValue({ ok: true, json: async () => ({ downloadPath, filename: "backup.cs" }) });
      await expect(downloadBrowserExport("account-archive")).rejects.toThrow("fileTransferFailed");
    }
    expect(click).not.toHaveBeenCalled();
  });

  it("does not start a download after a cancellation or failed preparation", async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    fetchMock.mockResolvedValue({ ok: false, status: 429 });
    await expect(downloadBrowserExport("diagnostics")).rejects.toThrow("fileTransferBusy");
    const controller = new AbortController();
    controller.abort();
    fetchMock.mockRejectedValue(controller.signal.reason);
    await expect(downloadBrowserExport("diagnostics", controller.signal)).rejects.toThrow();
    expect(click).not.toHaveBeenCalled();
  });
});
