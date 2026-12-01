import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { testBrowserLaunchOptions } from '../../../scripts/test-browser.mjs';

// Use the existing application composer harness to check each host's rendering and selection.
const origin = new URL(process.argv[2]);
assert.ok(['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname), 'Use a local Vite test host.');
const root = fileURLToPath(new URL('../../../', import.meta.url));
const output = path.join(root, '.codex-tmp/builtin-skills');
await mkdir(output, { recursive: true });
const labels = JSON.parse(await readFile(path.join(root, 'packages/i18n/src/catalogs/client/zh/skills.json'), 'utf8'));
const suffixes = ['chrome', 'computer-use', 'remote-command'];
const skills = suffixes.map(suffix => ({ name: `remoteai-${suffix}`,
  path: `/skills/remoteai-${suffix}/SKILL.md`, enabled: true, description: `remoteai-${suffix}` }));
const browser = await chromium.launch(testBrowserLaunchOptions());
try {
  for (const mode of ['local', 'remote', 'web']) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'zh-CN' });
    await page.addInitScript(() => localStorage.setItem('codex-switch:language', 'zh'));
    await page.route('**/e2e/chat-surface-theme-fixture.ts', route => route.fulfill({
      contentType: 'text/javascript', body: `export const surfaceSkills = ${JSON.stringify(skills)};
        export const surfaceDevices = [];
        export const loadSurfaceSkills = async () => ({data:[{skills:surfaceSkills,errors:[]}]});`,
    }));
    await page.goto(new URL(`/e2e/chat-surface-theme-harness.html?mode=${mode}`, origin).href);
    const local = mode === 'local';
    const input = page.getByRole('textbox', { name: local ? '消息' : '聊天消息', exact: true });
    const suggest = async text => { await input.fill(text); if (local) await input.press('End'); };
    const option = name => local
      ? page.getByRole('option').filter({ has: page.getByText(name, { exact: true }) })
      : page.getByRole('menuitem', { name: `使用技能 ${name}`, exact: true });
    for (const skill of skills) {
      await suggest(`/${skill.name}`);
      await option(skill.name).click();
      if (local) {
        const selected = JSON.parse(await input.locator('[data-skill]').getAttribute('data-skill'));
        assert.equal(selected.path, skill.path);
      } else {
        assert.equal(await input.inputValue(), `$${skill.name} `);
      }
    }
    await suggest('/remoteai');
    for (const [index, skill] of skills.entries()) {
      await option(skill.name).waitFor();
      await page.getByText(labels[`client.skills.codex-switch-${suffixes[index]}`], { exact: true }).waitFor();
    }
    await page.screenshot({ path: path.join(output, `${mode}-light-menu.png`) });
    await page.setViewportSize({ width: 900, height: 800 });
    await page.screenshot({ path: path.join(output, `${mode}-light-menu-narrow.png`) });
    await page.close();
    console.log(`Verified ${mode}: renamed skill labels, translated descriptions and selection.`);
  }
} finally { await browser.close(); }
