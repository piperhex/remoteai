import { expect, test } from "@playwright/test";
import { diagnosticsUpdates, sessions } from "./diagnostics-updates";

test("renders session pushes during a long reply and slow account reads", async ({ page }) => {
  let releaseAccounts = () => {};
  const accountGate = new Promise<void>(resolve => { releaseAccounts = resolve; });
  let accountReads = 0, pendingAccounts = 0, maximumPendingAccounts = 0;
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("https://fonts.googleapis.com/**", route => route.abort());
  const feed = await diagnosticsUpdates(page, {
    snapshot: input => input.operation === 'proxySessions' ? sessions(1) : undefined,
    async invoke(command) {
      if (command === "list_accounts") {
        accountReads++;
        maximumPendingAccounts = Math.max(maximumPendingAccounts, ++pendingAccounts);
        await accountGate;
        pendingAccounts--;
        return [];
      }
      if (command === "get_app_info") return { version: "test", codexHome: "C:/test/.codex" };
      return [];
    },
  });
  try {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto("/e2e/responsiveness-harness.html");
    await expect.poll(() => accountReads).toBe(1);
    await expect(page.getByText("Session 1", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Refresh burst" }).click();
    await page.getByRole("button", { name: "Start stream" }).click();
    const started = Date.now();
    await expect.poll(async () => Number(await page.getByLabel("Received characters").textContent()))
      .toBeGreaterThan(100_800);
    await page.getByLabel("Draft").fill("The draft remains editable while requests are running.");
    for (let index = 0; index < 5; index++) {
      await page.getByRole("button", { name: `Click ${index}`, exact: true }).click({ timeout: 2_000 });
    }
    await expect(page.getByRole("button", { name: "Click 5", exact: true })).toBeVisible();
    for (const count of [2, 3]) {
      await feed.push("proxySessions", sessions(count));
      await expect(page.getByText("Session " + count, { exact: true })).toBeVisible();
    }
    // Keep the original four-second rendering window while covering two former polling cycles.
    await page.waitForTimeout(Math.max(0, 4_200 - (Date.now() - started)));
    expect(feed.count("proxySessions")).toBe(1);
    expect(feed.commands.filter(command => command === "set_gui_tool_watch")).toHaveLength(1);
    expect(feed.commands).not.toContain("list_proxy_sessions");
    expect(accountReads).toBe(1);
    await expect(page.getByLabel("Accounts loading")).toHaveText("true");
    const updates = Number(await page.locator("[data-reply]").getAttribute("data-updates"));
    expect(updates).toBeGreaterThan(0);
    expect(updates).toBeLessThan(12);
    await page.getByRole("button", { name: "Stop stream" }).click({ timeout: 2_000 });
    await expect(page.locator("[data-reply]")).toContainText("STREAM_COMPLETED");
    await expect(page.getByLabel("Draft")).toHaveValue("The draft remains editable while requests are running.");
    releaseAccounts();
    await expect(page.getByLabel("Accounts loading")).toHaveText("false");
    expect(accountReads).toBe(2);
    expect(maximumPendingAccounts).toBe(1);
    await page.screenshot({ path: "../../.codex-tmp/desktop-responsiveness.png" });
    await page.getByRole("button", { name: "Toggle sessions" }).click();
    await expect(page.locator("table")).toHaveCount(0);
    await expect.poll(() => feed.count("proxySessions")).toBe(0);
    await feed.push("proxySessions", sessions(4));
    await expect(page.locator("table")).toHaveCount(0);
    expect(feed.commands).not.toContain("list_proxy_sessions");
    expect(errors).toEqual([]);
    console.info({ accountReads, maximumPendingAccounts, longReplyUpdates: updates });
  } finally {
    releaseAccounts();
  }
});
