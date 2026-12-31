import { readdirSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { PlaywrightTestConfig } from '@playwright/test';
import { specializedSuites } from './playwright.suites';
import chat from './playwright.chat.config';
import cli from './playwright.cli-gui.config';

function matches(patterns: PlaywrightTestConfig['testMatch'], file: string) {
  return [patterns ?? []].flat().some(pattern => {
    if (pattern instanceof RegExp) return pattern.test(file);
    const glob = pattern.replace(/^\*\*\//, '').replaceAll('.', '\\.').replaceAll('*', '.*');
    return new RegExp(`^${glob}$`).test(file);
  });
}

it('registers every specialized entry point so chat cannot rediscover their specs', () => {
  const configs = readdirSync(new URL('./', import.meta.url))
    .filter(file => /^playwright\..*\.config\.ts$/.test(file) && file !== 'playwright.chat.config.ts');
  expect(Object.keys(specializedSuites).sort()).toEqual(configs.sort());
  const specs = readdirSync(new URL('../e2e/', import.meta.url)).filter(file => file.endsWith('.pw.ts'));
  for (const file of specs) {
    const owners = Object.values(specializedSuites)
      .filter(config => config.testDir === '../e2e' && !config.grep && !config.grepInvert
        && matches(config.testMatch, file));
    const inChat = matches(chat.testMatch, file) && !matches(chat.testIgnore, file);
    expect(inChat, file).toBe(owners.length === 0);
  }
});

it('keeps remote GUI scenarios in chat when a specialized suite selects only Git tests', () => {
  expect(specializedSuites['playwright.git-loading.config.ts'].grep).toBeDefined();
  expect(matches(chat.testMatch, 'remote-gui.pw.ts')).toBe(true);
  expect(matches(chat.testIgnore, 'remote-gui.pw.ts')).toBe(false);
});

it('runs Git workspace flows in chat and keeps standalone fixtures on their own servers', () => {
  for (const name of ['git-staging', 'git-sync', 'git-timeline', 'git-workflows', 'git-pr-target']) {
    const file = name + '.pw.ts';
    expect(matches(chat.testMatch, file), file).toBe(true);
    expect(matches(chat.testIgnore, file), file).toBe(false);
  }
  for (const name of ['git-update', 'webhooks']) {
    const file = name + '.pw.ts';
    expect(matches(chat.testIgnore, file), file).toBe(true);
    expect(matches(specializedSuites[`playwright.${name}.config.ts`].testMatch, file), file).toBe(true);
  }
});

it('keeps one CLI server and all merged scenarios with their required timeout', () => {
  expect(Array.isArray(cli.webServer)).toBe(false);
  expect(cli.timeout).toBeGreaterThanOrEqual(120_000);
  for (const spec of ['cli-images.pw.ts', 'cli-model-send.pw.ts', 'cli-history-race.pw.ts']) {
    expect(matches(cli.testMatch, spec), spec).toBe(true);
  }
});

it('preserves only deliberate overlaps with different fixture modes', () => {
  const overlaps: Record<string, string[]> = {};
  const specs = readdirSync(new URL('../e2e/', import.meta.url)).filter(file => file.endsWith('.pw.ts'));
  for (const file of specs) {
    const owners = Object.entries(specializedSuites)
      .filter(([, config]) => config.testDir === '../e2e' && matches(config.testMatch, file))
      .map(([name]) => name);
    if (owners.length > 1) overlaps[file] = owners;
  }
  // Image/clipboard suites use distinct fixtures; remote GUI suites select different scenarios.
  expect(overlaps).toEqual({ 'image-preview-toolbar.pw.ts': [
    'playwright.image-ai.config.ts', 'playwright.image-annotation.config.ts',
  ], 'remote-gui.pw.ts': [
    'playwright.git-loading.config.ts', 'playwright.stream-rendering.config.ts',
  ], 'terminal-clipboard.pw.ts': [
    'playwright.clipboard-regression.config.ts', 'playwright.terminal.config.ts',
  ] });
});
