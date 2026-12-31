import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { testBrowserLaunchOptions } from "./test-browser.mjs";

import { composerUsageOverlayForTier as expression } from './fixtures/usage-statusline-source.mjs';
let browser;
before(async () => { browser = await chromium.launch(testBrowserLaunchOptions({ headless: true })); });
after(async () => { await browser?.close(); });

async function setup(page, dark = false) {
  await page.setContent(`<style>
    body { font: 14px system-ui; margin: 16px; background: ${dark ? "#202522" : "#fff"};
      color: ${dark ? "#eee" : "#222"}; --text-tertiary: ${dark ? "#abb8b0" : "#718078"}; }
    #composer { margin-top: 100px; border: 1px solid #aaa; padding: 12px; border-radius: 16px; }
    #toolbar { display: flex; align-items: center; justify-content: flex-end; }
    [contenteditable] { min-height: 48px; }
  </style><div id="composer" data-composer-surface-variant="default">
    <div contenteditable="true" aria-label="Message">Draft</div>
    <div id="toolbar"><div><div><button data-composer-navigation-target="reasoning">GPT-6-Astra</button>
    </div></div></div></div>`);
  await page.evaluate(() => {
    window.__CODEX_SWITCH_COMPOSER_STATUS_ALLOWED__ = true;
    window.__CODEX_SWITCH_FAST_MODE_ALLOWED__ = true;
    window.speedCalls = [];
    window.usageCalls = 0;
    window.codexSwitchSetServiceTier = tier => window.speedCalls.push(tier);
    window.codexSwitchRequestUsageSummary = () => { window.usageCalls += 1; };
  });
  await page.evaluate(expression());
  await page.evaluate(() => window.__CODEX_SWITCH_SPEED_SELECTOR__.updateUsage({
    enabled: true, totalTokens: 1234, estimatedCostUsd: 7.5, primaryRemainingPercent: 98,
  }));
}

test("following the client hides the proxy control without interrupting usage or accepting a stale reply", async () => {
  const wide = { width: 960, height: 300 };
  const page = await browser.newPage({ viewport: wide });
  try {
    await setup(page);
    const speed = page.locator("[data-speed-button]");
    await speed.click();
    await page.evaluate(expression("follow"));
    await page.evaluate(() => window.__CODEX_SWITCH_SPEED_SELECTOR__.completeSelection("priority", true));
    await expect(speed).toBeHidden();
    await expect(page.locator("[data-today-tokens]")).toBeVisible();
    await expect(page.locator("[data-today-tokens]")).toHaveText("1.2K");
    assert.equal(await page.evaluate(() => window.__CODEX_SWITCH_SPEED_SELECTOR__.tier), "follow");
    await page.screenshot({ path: ".codex-tmp/speed-overlay-follow.png", caret: "initial" });
    await page.setViewportSize({ width: 640, height: 300 });
    await expect(speed).toBeHidden();
    await expect(page.locator("[data-today-tokens]")).toBeHidden();
    await page.screenshot({ path: ".codex-tmp/speed-overlay-narrow.png", caret: "initial" });
    await page.setViewportSize(wide);
    await page.evaluate(expression("ultrafast"));
    await expect(page.locator("[data-today-tokens]")).toBeVisible();
    await expect(speed).toBeVisible();
    await expect(speed).toHaveAttribute("data-speed", "ultrafast");
    await page.screenshot({ path: ".codex-tmp/speed-overlay-ultrafast.png", caret: "initial" });
    assert.deepEqual(await page.evaluate(() => window.speedCalls), ["priority"]);
  } finally { await page.close(); }
});

test("keeps one usage and speed control when React moves the picker or stale overlays remain", async () => {
  const page = await browser.newPage();
  try {
    await setup(page);
    await page.evaluate(() => {
      window.originalSelector = document.querySelector("[data-codex-switch-speed-selector]");
      const toolbar = document.getElementById("toolbar");
      const wrapper = document.createElement("div");
      const model = document.querySelector('[data-composer-navigation-target="reasoning"]').parentElement.parentElement;
      toolbar.append(wrapper);
      wrapper.append(model);
      toolbar.prepend(window.originalSelector.cloneNode(true));
    });
    await expect(page.locator("[data-codex-switch-speed-selector]")).toHaveCount(1);
    assert.equal(await page.evaluate(() => document.querySelector("[data-codex-switch-speed-selector]")
      === window.originalSelector), true);
    await page.evaluate(expression());
    await page.getByRole("button", { name: /切换|Fast|加速/ }).click();
    assert.equal(await page.evaluate(() => window.speedCalls.length), 1);
    await page.evaluate(() => document.querySelector('[data-composer-navigation-target="reasoning"]').remove());
    await expect(page.locator("[data-codex-switch-speed-selector]")).toHaveCount(0);
  } finally { await page.close(); }
});

test("reserves separate clickable slots for the responsive model picker, speed and send", async () => {
  const page = await browser.newPage();
  try {
    await setup(page);
    await page.addStyleTag({ content: `
      #toolbar [data-composer-trailing-controls] { display: contents }
      #model-slot { position: relative; display: flex; flex: 1; flex-direction: row-reverse; min-width: 28px }
      #model-width { flex: 1; min-width: 0; height: 28px; container: model / inline-size }
      #model-layer { position: absolute; inset: 0; display: flex; justify-content: end; align-items: center }
      #model-slot button { height: 28px; white-space: nowrap }
      #model-slot .measure { visibility: hidden; overflow: hidden; white-space: nowrap }
      @container model (max-width: 28px) { #model-slot .label { display: none } }
    ` });
    await page.locator("#toolbar").evaluate(toolbar => {
      toolbar.innerHTML = `<span data-composer-trailing-controls>
        <span id="model-slot"><span id="model-width"><span id="model-layer">
          <button data-composer-navigation-target="reasoning">6<span class="label"> Astra Max</span></button>
        </span></span><span class="measure">6 Astra Max</span></span><button id="send">↑</button>
      </span>`;
    });
    const model = page.locator('[data-composer-navigation-target="reasoning"]');
    const speed = page.locator("[data-speed-button]");
    const send = page.locator("#send");
    for (const width of [480, 110, 480]) {
      await page.locator("#toolbar").evaluate((toolbar, width) => { toolbar.style.width = `${width}px`; }, width);
      await expect(model.locator(".label")).toBeVisible({ visible: width !== 110 });
      const [picker, toggle, submit] = await Promise.all([model, speed, send].map(control => control.boundingBox()));
      assert.ok(picker.x + picker.width <= toggle.x, "the model picker must end before the speed button");
      assert.ok(toggle.x + toggle.width <= submit.x, "the speed button must end before Send");
      assert.equal(toggle.height, picker.height);
      assert.equal(toggle.y, picker.y);
      for (const control of [model, speed, send]) await control.click({ trial: true });
    }
  } finally { await page.close(); }
});

test("renders the GUI lightning states and stays responsive during pending speed and usage requests", async () => {
  const page = await browser.newPage({ viewport: { width: 720, height: 400 } });
  try {
    await setup(page);
    const speed = page.locator("[data-speed-button]");
    await expect(page.getByRole("switch")).toHaveCount(0);
    await expect(page.locator("[data-speed-label]")).toHaveCount(0);
    await expect(speed).toHaveAttribute("data-speed", "normal");
    for (const [tier, mode, bolts, key] of [
      ["priority", "fast", 1, "Space"], ["ultrafast", "ultrafast", 2, "Enter"],
      ["default", "normal", 0, null],
    ]) {
      if (key) { await speed.focus(); await speed.press(key); }
      else await speed.click();
      await expect(speed).toHaveAttribute("data-speed", mode);
      await expect(speed).toHaveAttribute("aria-busy", "true");
      await expect(speed).toBeDisabled();
      await expect(speed.locator(".is-lit")).toHaveCount(bolts);
      await page.locator("[contenteditable]").fill(`Draft in ${mode}`);
      assert.equal(await page.locator("[contenteditable]").textContent(), `Draft in ${mode}`);
      const requests = await page.evaluate(() => {
        const state = window.__CODEX_SWITCH_SPEED_SELECTOR__;
        state.requestUsage();
        const count = window.usageCalls;
        for (let index = 0; index < 5; index += 1) state.requestUsage();
        return [count, window.usageCalls];
      });
      assert.equal(requests[0], requests[1]);
      await page.evaluate(tier => window.__CODEX_SWITCH_SPEED_SELECTOR__.completeSelection(tier, true), tier);
      await expect(speed).toBeEnabled();
    }
    assert.deepEqual(await page.evaluate(() => window.speedCalls), ["priority", "ultrafast", "default"]);
    await expect(page.locator("[data-today-tokens]")).toHaveText("1.2K");
  } finally { await page.close(); }
});

test("restores Ultrafast on refresh and remount, with compact localized tooltips in both palettes", async () => {
  for (const dark of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 420, height: 400 } });
    try {
      await setup(page, dark);
      await page.evaluate(expression("ultrafast"));
      await page.evaluate(() => window.__CODEX_SWITCH_SPEED_SELECTOR__.updateLanguage("zh"));
      await expect(page.locator("[data-speed-button]")).toHaveAccessibleName(/^超快模式/);
      await page.evaluate(() => window.__CODEX_SWITCH_SPEED_SELECTOR__.updateLanguage("ru"));
      const speed = page.locator("[data-speed-button]");
      await expect(speed).toHaveAttribute("data-speed", "ultrafast");
      await expect(speed.locator(".is-lit")).toHaveCount(2);
      await speed.hover();
      const tooltip = page.getByRole("tooltip");
      await expect(tooltip).toBeVisible();
      await expect(tooltip).toContainText("Сверхбыстрый режим");
      const bounds = await tooltip.boundingBox();
      assert.ok(bounds.width <= 400);
      assert.ok(bounds.x >= 8);
      assert.equal(await speed.locator("path").first().getAttribute("fill"), "#9560ed");
      await page.evaluate(() => document.querySelector("[data-codex-switch-speed-selector]").remove());
      await expect(speed).toHaveCount(1);
      await expect(speed).toHaveAttribute("data-speed", "ultrafast");
      await expect(speed.locator(".is-lit")).toHaveCount(2);
      await page.evaluate(() => {
        window.__CODEX_SWITCH_COMPOSER_STATUS_ALLOWED__ = false;
        window.__CODEX_SWITCH_REFRESH_SPEED_SELECTOR__();
      });
      await expect(speed).toHaveCount(0);
    } finally { await page.close(); }
  }
});
