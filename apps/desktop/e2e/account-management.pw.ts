import { expect, test, type Page } from "@playwright/test";

interface AccountViewOptions {
  mode: "table" | "cards";
  navigation: "top" | "sidebar";
  proxyRunning?: boolean;
}

async function prepareAccounts(page: Page, options: AccountViewOptions) {
  await page.addInitScript(({ mode, navigation, proxyRunning = true }) => {
    localStorage.setItem("codex-switch:language", "zh");
    localStorage.setItem("codex-switch:account-display-mode", mode);
    localStorage.setItem("codex-switch:navigation-style", navigation);
    localStorage.setItem("codex-switch:local-proxy-port", "8080");
    localStorage.setItem("codex-switch:local-proxy-running", String(proxyRunning));
    localStorage.setItem("codex-switch:providers", JSON.stringify([{
      id: "test-provider", name: "示例中转", kind: "custom", group: "group1",
      baseUrl: "https://example.com/v1", model: "example-model", models: ["example-model"],
      apiFormat: "openaiResponses", active: false, autoSwitchEnabled: true, hasApiKey: true,
    }]));
  }, options);
  await page.goto("/");
  await page.getByRole("button", { name: "账户管理", exact: true }).click();
  await expect(page.getByRole("tab", { name: "官方账户", exact: true })).toBeVisible();
}

async function toolbarGeometry(page: Page) {
  return page.locator("main > header").evaluate(header => {
    const bounds = (element: Element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    return [header, ...header.querySelectorAll('[role="tablist"], .topbar-actions, .topbar-actions button')]
      .filter(element => element.getClientRects().length).map(bounds);
  });
}

for (const [width, font] of [[1440, 14], [1030, 14], [900, 18]]) {
  test(`proxy toggle preserves account toolbar geometry at ${width}px and ${font}px type`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.addInitScript(font => localStorage.setItem("codex-switch:global-font-size", String(font)), font);
    await prepareAccounts(page, { mode: "table", navigation: "sidebar", proxyRunning: false });
    const title = page.getByRole("heading", { name: "账户管理", exact: true });
    await expect(title).toBeVisible();
    const heatmap = page.locator(".token-heatmap");
    await expect(heatmap).toBeHidden();
    const before = await toolbarGeometry(page);
    const box = (await title.boundingBox())!;
    await page.getByRole("switch", { name: "启动代理" }).click();
    await page.locator(".ant-popconfirm").getByRole("button", { name: "启动代理" }).click();
    await expect(heatmap).toBeVisible();
    await expect(heatmap).toHaveAttribute("aria-busy", "false");
    const region = (await heatmap.boundingBox())!;
    expect(box.x).toBeCloseTo(region.x, 0);
    expect(box.y + box.height / 2).toBeCloseTo(region.y + region.height / 2, 0);
    expect(await toolbarGeometry(page)).toEqual(before);
    await page.getByRole("switch", { name: "停止代理" }).click();
    await expect(page.getByRole("switch", { name: "启动代理" })).toBeEnabled();
    await expect(title).toBeVisible();
    await expect(heatmap).toBeHidden();
    expect(await title.boundingBox()).toEqual(box);
    expect(await toolbarGeometry(page)).toEqual(before);
    await expect(page.getByRole("button", { name: "自定义图片模型" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "自动切号", exact: true })).toBeDisabled();
  });
}

for (const mode of ["table", "cards"] as const) {
  for (const navigation of ["sidebar", "top"] as const) {
    test(`${navigation} navigation switches ${mode} and actions together`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.setViewportSize({ width: 1440, height: 900 });
      await prepareAccounts(page, { mode, navigation });
      const official = page.getByRole("tabpanel", { name: "官方账户", exact: true });
      const providers = page.getByRole("tabpanel", { name: "三方模型及中转", exact: true });
      const providerTab = page.getByRole("tab", { name: "三方模型及中转", exact: true });
      const nav = page.locator(`.${navigation}-tabs`);
      await expect(nav.getByRole("button", { name: "三方模型及中转", exact: true })).toHaveCount(0);
      await expect(official).toBeVisible();
      await expect(official.locator(mode === "table" ? "table" : ".account-card").first()).toBeVisible();
      const actions = page.locator("main > header .topbar-actions");
      const connection = actions.getByRole("button", { name: "Codex 不可用", exact: true });
      const proxy = actions.getByRole("switch", { name: "停止代理", exact: true });
      await expect(connection).toBeInViewport();
      await expect(connection).toBeDisabled();
      await expect(proxy).toBeChecked();
      await expect(page.locator(".window-titlebar").getByRole("switch", { name: "停止代理" })).toHaveCount(0);
      await expect(page.locator(".window-titlebar .codex-connection-control")).toHaveCount(0);
      const badge = (await connection.boundingBox())!;
      const settings = (await actions.getByRole("button", { name: "代理设置", exact: true }).boundingBox())!;
      expect(badge.x).toBeCloseTo((await actions.boundingBox())!.x, 0);
      expect(settings.x).toBeGreaterThan(badge.x + badge.width);
      expect(settings.y + settings.height / 2).toBeCloseTo(badge.y + badge.height / 2, 0);
      await expect(page.getByRole("button", { name: "添加/更新账户", exact: true })).toBeVisible();
      await page.screenshot({ path: `../../.codex-tmp/account-management-official-${navigation}-${mode}.png` });
      await providerTab.click();
      await expect(providerTab).toHaveAttribute("aria-selected", "true");
      await expect(official).toBeHidden();
      await expect(providers).toBeVisible();
      await expect(providers.locator(mode === "table" ? "table" : ".provider-card").first()).toBeVisible();
      await expect(providers.getByText("示例中转", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "聚合 API 管理", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "添加/更新账户", exact: true })).toHaveCount(0);
      await expect(nav.getByRole("button", { name: "账户管理", exact: true })).toHaveAttribute("aria-current", "page");
      await page.screenshot({ path: `../../.codex-tmp/account-management-${navigation}-${mode}.png` });
      await page.setViewportSize({ width: 900, height: 800 });
      await expect(connection).toBeInViewport();
      await expect(proxy).toBeInViewport();
      await expect(page.getByRole("button", { name: "分组管理", exact: true })).toBeInViewport();
      await expect(page.getByRole("button", { name: "ChatGPT工具", exact: true })).toBeInViewport();
      await expect(providers.locator(mode === "table" ? "table" : ".provider-card").first()).toBeInViewport();
      await page.screenshot({ path: `../../.codex-tmp/account-management-narrow-${navigation}-${mode}.png` });
      await providerTab.press("ArrowLeft");
      await expect(page.getByRole("tab", { name: "官方账户", exact: true })).toBeFocused();
      await expect(official).toBeVisible();
      await expect(providers).toBeHidden();
      await expect(page.getByRole("button", { name: "添加/更新账户", exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "聚合 API 管理", exact: true })).toHaveCount(0);
      expect(errors).toEqual([]);
    });
  }
}

test("app integration toolbar and square panels span the available width", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1080 });
  await prepareAccounts(page, { mode: "table", navigation: "sidebar", proxyRunning: false });
  await page.getByRole("tab", { name: "三方 App 接入", exact: true }).click();
  const panel = page.locator(".third-party-apps-page");
  const notice = panel.locator(".third-party-apps-setup");
  const card = panel.locator(".third-party-apps-card");
  await expect(notice).toBeVisible();
  await expect(card).toBeVisible();
  for (const element of [notice, card, card.locator(".ant-card-body"), panel.getByRole("list")]) {
    await expect(element).toHaveCSS("border-radius", "0px");
  }
  const container = page.locator("main.claude-code-main");
  await expect(container).toHaveCSS("scrollbar-gutter", "auto");
  const main = (await container.boundingBox())!;
  for (const element of [page.locator("main > header"), panel, notice, card]) {
    const box = (await element.boundingBox())!;
    expect(box.x).toBe(main.x);
    expect(box.width).toBe(main.width);
  }
  await page.setViewportSize({ width: 900, height: 720 });
  expect(await panel.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  const last = panel.getByRole("listitem").last();
  await expect(last).not.toBeInViewport();
  await panel.hover();
  await page.mouse.wheel(0, 1000);
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(page.locator("main > header")).toBeInViewport();
});

for (const navigation of ["sidebar", "top"] as const) {
  test(`${navigation} app integration keeps the two switches above its app list`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 900 });
    await prepareAccounts(page, { mode: "table", navigation });
    const appTab = page.getByRole("tab", { name: "三方 App 接入", exact: true });
    const panel = page.getByRole("tabpanel", { name: "三方 App 接入", exact: true });
    await appTab.click();
    await expect(appTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator(`.${navigation}-tabs`).getByRole("button", { name: "三方 App 接入" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "账户管理", exact: true })).toHaveAttribute("aria-current", "page");
    const toolbar = page.locator("main > header");
    await expect(toolbar.locator("#third-party-apps-topbar-actions").getByRole("switch")).toHaveCount(2);
    await expect(toolbar.getByRole("switch", { name: "停止代理", exact: true })).toBeChecked();
    const master = toolbar.getByRole("switch", { name: "写入三方 App", exact: true });
    const codex = toolbar.getByRole("switch", { name: "同时写入 Codex", exact: true });
    await expect(master).not.toBeChecked();
    await master.click();
    await expect(master).toBeChecked();
    await codex.click();
    await expect(codex).not.toBeChecked();
    await expect(panel.getByRole("listitem")).toHaveCount(8);
    await expect(panel.getByRole("switch", { name: "向 Claude Code 写入配置" })).toBeEnabled();
    const tools = toolbar.getByRole("button", { name: "ChatGPT工具", exact: true });
    await expect(toolbar.getByRole("button", { name: "工具箱", exact: true })).toHaveCount(0);
    await tools.click();
    const menu = page.getByRole("menu", { name: "ChatGPT工具" });
    await expect(menu.getByRole("menuitem", { name: "系统提示词" })).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /ChatGPT|回收站|Codex 配置/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await page.screenshot({ path: `../../.codex-tmp/account-management-apps-${navigation}.png` });
    await page.setViewportSize({ width: 900, height: 800 });
    await expect(master).toBeInViewport();
    await expect(codex).toBeInViewport();
    await expect(panel.getByRole("listitem").first()).toBeInViewport();
    await expect(panel.locator(".third-party-app-identity").first()).toHaveCSS("white-space", "nowrap");
    await page.screenshot({ path: `../../.codex-tmp/account-management-apps-narrow-${navigation}.png` });
    await appTab.press("Home");
    await expect(panel).toBeHidden();
    await expect(page.getByRole("tab", { name: "官方账户", exact: true })).toBeFocused();
    await appTab.click();
    await expect(master).toBeChecked();
    await expect(codex).not.toBeChecked();
    await page.getByRole("button", { name: "切换到暗黑主题", exact: true }).click();
    await page.screenshot({ path: `../../.codex-tmp/account-management-apps-dark-${navigation}.png` });
    expect(errors).toEqual([]);
  });
}
