import { expect, test, type Page } from "@playwright/test";
import { testBrowserLaunchOptions } from "../../../scripts/test-browser.mjs";

test.use({ launchOptions: testBrowserLaunchOptions({
  args: ["--enable-caret-browsing", "--blink-settings=caretBrowsingEnabled=true"],
  ignoreDefaultArgs: ["--hide-scrollbars"],
}) });

const currentSpeed = ".account-table-toolbar-summary:visible .external-proxy-speed";

async function checkMenu(page: Page, display: string, width: number) {
  await page.setViewportSize({ width, height: 900 });
  const speed = page.locator(currentSpeed);
  const context = page.locator(".account-table-toolbar-summary:visible .model-context-window-control");
  await expect(speed).toBeInViewport();
  const contextBox = await context.boundingBox();
  const speedBox = await speed.boundingBox();
  const aligned = Math.abs(speedBox!.y + speedBox!.height / 2 - contextBox!.y - contextBox!.height / 2) < 2;
  if (aligned) expect(speedBox!.x).toBeGreaterThanOrEqual(contextBox!.x + contextBox!.width);
  else expect(speedBox!.y).toBeGreaterThanOrEqual(contextBox!.y + contextBox!.height);
  await speed.focus();
  await speed.press("Enter");
  const menu = page.locator(".ant-dropdown-menu:visible");
  await expect(menu).toBeVisible();
  await expect(menu).toBeInViewport({ ratio: 1 });
  expect((await menu.boundingBox())!.width).toBeLessThanOrEqual(400);
  await expect(menu.locator(".ant-dropdown-menu-item-selected")).toContainText("跟随客户端");
  await page.screenshot({
    path: `../../.codex-tmp/external-speed-${display}-${width}.png`, animations: "disabled", caret: "initial",
  });
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
}

for (const display of ["table", "cards"]) {
  test(`external proxy offers client or explicit speeds in ${display} view`, async ({ page }) => {
    test.slow();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.addInitScript((display) => {
      localStorage.setItem("codex-switch:language", "zh");
      localStorage.setItem("codex-switch:account-display-mode", display);
      localStorage.setItem("codex-switch:local-proxy-port", "8080");
      localStorage.setItem("codex-switch:local-proxy-running", "true");
      localStorage.setItem("codex-switch:token-usage-refresh-seconds", "1");
      localStorage.setItem("codex-switch:theme-mode", display === "cards" ? "dark" : "light");
      localStorage.setItem("codex-switch:global-font-size", display === "cards" ? "20" : "14");
    }, display);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/");
    await page.getByRole("button", { name: "账户管理", exact: true }).click();
    const speed = page.locator(currentSpeed);
    await expect(speed).toHaveAttribute("data-tier", "default");
    await expect(speed).toHaveCSS("caret-color", "rgba(0, 0, 0, 0)");
    const menu = page.locator(".ant-dropdown-menu:visible");
    for (const [mode, tier] of [["快速模式", "priority"], ["超快模式", "ultrafast"],
      ["普通模式", "default"], ["跟随客户端", "follow"]] as const) {
      await speed.click();
      await expect(menu).toContainText("固定速度会覆盖 Codex 的速度设置");
      await expect(menu).toContainText("未指定时由服务端决定");
      await menu.getByRole("menuitem", { name: new RegExp(`^${mode}`) }).click();
      await expect(speed).toHaveAttribute("data-tier", tier);
      await expect(speed).toHaveAccessibleName(`外部代理速度：${mode}`);
      expect(await page.evaluate(() => localStorage.getItem("codex-switch:local-proxy-service-tier"))).toBe(tier);
    }
    await page.reload();
    await page.getByRole("button", { name: "账户管理", exact: true }).click();
    await expect(speed).toHaveAttribute("data-tier", "follow");
    for (const width of [1440, 900]) await checkMenu(page, display, width);
    const toolbox = page.getByRole("button", { name: "ChatGPT工具", exact: true });
    await expect(toolbox).toHaveCSS("border-radius", "9px");
    await toolbox.click();
    const tools = page.getByRole("menu", { name: "ChatGPT工具", exact: true });
    await expect(tools).toBeVisible();
    await expect(tools.getByRole("menuitem", { name: /普通|Fast|快速|跟随客户端/ })).toHaveCount(0);
    expect((await tools.boundingBox())!.width).toBeLessThanOrEqual(400);
    await page.screenshot({ path: `../../.codex-tmp/external-speed-toolbox-${display}.png`, animations: "disabled" });
    expect(errors).toEqual([]);
  });
}

test("external proxy speed stays disabled while the proxy is stopped", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("codex-switch:language", "zh");
    localStorage.setItem("codex-switch:local-proxy-port", "8080");
    localStorage.setItem("codex-switch:local-proxy-running", "false");
    localStorage.setItem("codex-switch:local-proxy-service-tier", "ultrafast");
  });
  await page.goto("/");
  await page.getByRole("button", { name: "账户管理", exact: true }).click();
  const speed = page.locator(currentSpeed);
  await expect(speed).toBeDisabled();
  await expect(speed).toHaveAttribute("data-tier", "default");
  await speed.locator("..").hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("请先启动本地代理");
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await expect(page.locator(".ant-tooltip:visible").filter({ has: tooltip })).toHaveCSS("opacity", "1");
  await page.screenshot({
    path: "../../.codex-tmp/external-speed-stopped.png", animations: "disabled", caret: "initial",
  });
});

test("external proxy keeps the fixed speed and explains overrides when changing language offline", async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("codex-switch:language", "zh");
    localStorage.setItem("codex-switch:local-proxy-port", "8080");
    localStorage.setItem("codex-switch:local-proxy-running", "true");
    localStorage.setItem("codex-switch:local-proxy-service-tier", "priority");
  });
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/");
  await page.getByRole("button", { name: "账户管理", exact: true }).click();
  const speed = page.locator(currentSpeed);
  await expect(speed).toHaveAttribute("data-tier", "priority");
  await page.context().setOffline(true);
  for (const [language, name, warning] of [
    ["en", "Follow client", "overrides the speed set in Codex"],
    ["ja", "クライアントに従う", "Codex の速度設定よりも優先"],
    ["ru", "Как в клиенте", "заменяет настройку скорости в Codex"],
    ["zh", "跟随客户端", "会覆盖 Codex 的速度设置"],
  ]) {
    await page.evaluate(detail => window.dispatchEvent(
      new CustomEvent("codex-switch:language-changed", { detail }),
    ), language);
    await speed.click();
    const menu = page.locator(".ant-dropdown-menu:visible");
    await expect(menu).toContainText(name);
    await expect(menu).toContainText(warning);
    await expect(menu.locator(".ant-dropdown-menu-item-selected")).toContainText(await speed.innerText());
    await expect(menu).toBeInViewport({ ratio: 1 });
    await page.screenshot({
      path: `../../.codex-tmp/external-speed-fixed-${language}.png`, animations: "disabled", caret: "initial",
    });
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(speed).toHaveAttribute("data-tier", "priority");
  }
});
