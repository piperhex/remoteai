import { expect, type Page } from '@playwright/test';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { sample, sampleProvider } = require('../../../shared/accounts/testing/antigravityAccount') as
  typeof import('../../../shared/accounts/testing/antigravityAccount');

export async function dragReasoning(page: Page, start: number, end: number) {
  const slider = page.getByRole('slider', { name: '推理强度', exact: true });
  await expect(slider).toBeEnabled();
  // Wait for the opening popover to settle before measuring the drag coordinates.
  await slider.hover({ trial: true });
  const bounds = await slider.boundingBox();
  if (!bounds) throw new Error('Missing reasoning slider');
  const x = (fraction: number) => bounds.x + 14 + (bounds.width - 28) * fraction;
  const y = bounds.y + bounds.height / 2;
  await page.mouse.move(x(start), y);
  await page.mouse.down();
  await page.mouse.move(x(end), y, { steps: 8 });
  await page.mouse.up();
  await page.mouse.move(bounds.x - 30, y);
}

export async function savedVariant(page: Page) {
  let selection = { model: 'gemini-3.1-pro-low', effort: 'high' };
  let revision = 1;
  await page.route('**/__codex_switch__/api/invoke', async route => {
    const { command, args } = route.request().postDataJSON();
    if (command === 'codex_gui_account_selection') {
      return route.fulfill({ json: { ok: true, result: { kind: 'provider', id: sample.id } } });
    }
    if (command === 'list_providers') {
      return route.fulfill({ json: { ok: true, result: [sampleProvider(sample)] } });
    }
    if (command === 'codex_gui_set_model_settings') { selection = args.selection; revision++; }
    else if (command !== 'codex_gui_model_settings') return route.fallback();
    return route.fulfill({ json: { ok: true, result: { threadId: args.threadId ?? null, revision, selection } } });
  });
  return () => selection;
}
