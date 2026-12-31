// @vitest-environment jsdom
import { ConfigProvider } from "antd";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { loadLocalProxyStatus } from "../../api/backend";
import { translate, type Translate } from "../../i18n";
import type { LocalProxyStatus } from "../../types";
import { ExternalProxySpeedButton } from "./ExternalProxySpeedButton";

const t: Translate = (key, values) => translate("en", key, values);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reads legacy fast mode and lets providers without fast support return to client control", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  const computed = window.getComputedStyle.bind(window);
  vi.spyOn(window, "getComputedStyle").mockImplementation(element => computed(element));
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  const legacy: LocalProxyStatus = {
    ...await loadLocalProxyStatus(), serviceTier: undefined, running: true,
    fastModeEnabled: true, fastModeAvailable: false,
  };
  const render = (proxy: LocalProxyStatus, busy = false) => act(async () => {
    root.render(<ConfigProvider theme={{ token: { motion: false } }}>
      <ExternalProxySpeedButton proxy={proxy} busy={busy} onChange={onChange} t={t} />
    </ConfigProvider>);
  });
  try {
    await render(legacy);
    const button = container.querySelector("button")!;
    expect(button.dataset.tier).toBe("priority");
    await act(async () => button.click());
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
    expect(items.map(item => item.getAttribute("aria-disabled") === "true")).toEqual([false, false, true, true]);
    expect(document.body.textContent).toContain(t("usage.speedUnavailable"));
    await act(async () => items[0].click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith("follow");
    await render({ ...legacy, serviceTier: "follow" }, true);
    expect(button.disabled).toBe(true);
    expect(button.dataset.tier).toBe("follow");
    await render({ ...legacy, fastModeEnabled: false });
    expect(button.dataset.tier).toBe("default");
    await act(async () => button.click());
    const current = document.querySelector<HTMLElement>(".ant-dropdown-menu-item-selected")!;
    await act(async () => current.click());
    expect(onChange).toHaveBeenLastCalledWith("default");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
