import { expect, type Locator, type Page } from '@playwright/test';

interface PickerControls {
  model: Locator;
  input: Locator;
  panel: Locator;
  capture: (state: string) => Promise<Buffer>;
}

export async function expectChatScrollbar(list: Locator) {
  const style = await list.evaluate(element => {
    const track = getComputedStyle(element, '::-webkit-scrollbar');
    const thumb = getComputedStyle(element, '::-webkit-scrollbar-thumb');
    const button = getComputedStyle(element, '::-webkit-scrollbar-button');
    const { scrollbarColor, scrollbarWidth } = getComputedStyle(element);
    return { track: track.width, thumb: thumb.minHeight, inset: thumb.borderRightWidth,
      button: button.display, scrollbarColor, scrollbarWidth };
  });
  expect(style).toEqual({ track: '8px', thumb: '36px', inset: '2px', button: 'none',
    scrollbarColor: 'auto', scrollbarWidth: 'auto' });
}

type Point = { x: number; y: number };

async function swipe(page: Page, from: Point, to: Point) {
  const finger = (ratio: number) => [{
    x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio,
  }];
  const touch = await page.context().newCDPSession(page);
  try {
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] });
    for (const ratio of [.125, .375, .625, .875, .999]) {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: finger(ratio) });
    }
    // Lift the finger at rest so momentum scrolling will not swallow the next tap.
    await page.waitForTimeout(150);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [to] });
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await touch.detach(); }
}

export async function swipeList(page: Page, list: Locator, direction: 'start' | 'end' = 'end') {
  // Let the popup finish positioning before deriving touch coordinates from its bounding box.
  await list.tap({ trial: true });
  const rect = await list.boundingBox();
  if (!rect) throw new Error('Missing scroll viewport');
  const x = rect.x + rect.width / 2;
  const point = (ratio: number) => ({ x, y: rect.y + rect.height * (direction === 'end' ? ratio : 1 - ratio) });
  for (let count = 0; count < 5; count++) {
    const distance = await list.evaluate((node, target) => target === 'start' ? node.scrollTop
      : node.scrollHeight - node.clientHeight - node.scrollTop, direction);
    if (distance < 1) break;
    await swipe(page, point(.9), point(.1));
  }
}

async function openPicker(page: Page, ui: PickerControls, phone: boolean) {
  const { model, input, capture } = ui;
  await expect(model).toHaveText(phone ? 'GPT-6 · 高' : 'GPT-6高');
  if (!phone) {
    const triggers = page.getByRole('button', { name: /^模型与推理强度/ });
    await expect(triggers).toHaveCount(2);
    const [main, side] = await triggers.evaluateAll(buttons => buttons.map(button => {
      const { fontSize, lineHeight, color } = getComputedStyle(button);
      return { fontSize, lineHeight, color, height: button.clientHeight };
    }));
    expect(side).toEqual(main);
  }
  await expect(model).toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  await expect(input).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
  if (phone) await model.tap();
  else await model.click();
  const choose = page.getByRole('button', { name: phone ? '设置模型' : '选择模型', exact: true });
  await choose.click({ trial: true });
  await capture('effort');
  if (phone) await choose.tap();
  else await choose.click();
  const list = page.getByRole(phone ? 'navigation' : 'menu', { name: '选择模型' });
  const option = (name: string) => list.getByRole(phone ? 'button' : 'menuitemradio', { name, exact: true });
  await expect(option('GPT-6')).toHaveAttribute(phone ? 'aria-pressed' : 'aria-checked', 'true');
  await list.hover({ trial: true });
  await capture('models');
  await expectChatScrollbar(list);
  expect(await list.evaluate(node =>
    node.parentElement!.getBoundingClientRect().right - node.getBoundingClientRect().right)).toBe(0);
  return { list, option };
}

async function closePicker(page: Page, ui: PickerControls, phone: boolean) {
  if (phone) await page.touchscreen.tap(24, 60);
  else await page.keyboard.press('Escape');
  await expect(ui.model).toHaveAttribute('aria-expanded', 'false');
  await expect(ui.input).toBeVisible();
}

async function swipeEffort(page: Page, start: Locator, end: Locator) {
  await start.tap({ trial: true });
  const from = await start.boundingBox();
  const to = await end.boundingBox();
  if (!from || !to) throw new Error('Missing effort options');
  const y = from.y + from.height / 2;
  await swipe(page, { x: from.x + from.width / 2, y }, { x: to.x + to.width / 2, y });
}

async function dragEffort(page: Page, slider: Locator) {
  const rect = await slider.boundingBox();
  if (!rect) throw new Error('Missing effort slider');
  const y = rect.y + rect.height / 2;
  await page.mouse.move(rect.x + rect.width * .42, y);
  await page.mouse.down();
  await page.mouse.move(rect.x + rect.width * .58, y, { steps: 5 });
  await page.mouse.up();
  await expect(slider).toHaveAttribute('aria-valuetext', '极高');
}

export async function persistentPicker(page: Page, ui: PickerControls, phone: boolean) {
  const { option } = await openPicker(page, ui, phone);
  const astra = option('GPT-6.3-Astra');
  if (phone) {
    await astra.tap();
    const group = page.getByRole('radiogroup', { name: '推理强度' });
    const medium = group.getByRole('radio', { name: '中', exact: true });
    const extraHigh = group.getByRole('radio', { name: '极高', exact: true });
    await expect(medium).toBeChecked();
    await ui.capture('recommended');
    await swipeEffort(page, medium, extraHigh);
    await expect(extraHigh).toBeChecked();
    await ui.capture('xhigh');
    await group.getByRole('radio', { name: '持续模式' }).tap();
    await expect(group.getByRole('radio', { name: '持续模式' })).toBeChecked();
    expect(await group.evaluate(node => {
      const rail = node.parentElement!;
      const { paddingTop, paddingBottom } = getComputedStyle(rail);
      return rail.clientHeight - node.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
    })).toBeLessThanOrEqual(1);
  } else {
    await astra.click();
    const slider = page.getByRole('slider', { name: '推理强度' });
    await expect(slider).toHaveAttribute('aria-valuetext', '中');
    await ui.capture('recommended');
    await slider.press('ArrowRight');
    await expect(slider).toHaveAttribute('aria-valuetext', '高');
    await dragEffort(page, slider);
    await ui.capture('xhigh');
    await page.getByRole('button', { name: '恢复推荐推理强度' }).click();
    await expect(slider).toHaveAttribute('aria-valuetext', '中');
    await page.getByRole('button', { name: '持续模式', exact: true }).click();
    await expect(slider).toHaveAttribute('aria-valuetext', '持续模式');
    await page.mouse.move(0, 0);
    await expect(page.getByRole('button', { name: '选择模型', exact: true })).toContainText('GPT-6.3-Astra');
    const popup = page.getByRole('dialog', { name: '模型与推理强度', exact: true });
    expect((await popup.boundingBox())!.x).toBeGreaterThanOrEqual((await ui.panel.boundingBox())!.x);
  }
  await ui.capture('persistent');
  await closePicker(page, ui, phone);
  await expect(ui.model).toHaveAccessibleName(/GPT-6\.3-Astra.*持续模式/);
}

export async function chooseModel(page: Page, ui: PickerControls, { mode, extended }: {
  mode: string; extended?: boolean;
}) {
  const { model, capture } = ui;
  const phone = mode === 'phone';
  const { list, option } = await openPicker(page, ui, phone);
  const overflows = () => list.evaluate(node => node.scrollHeight > node.clientHeight);
  expect(await overflows()).toBe(!!extended);
  if (!phone && process.platform === 'win32') {
    const track = await list.evaluate(node => Math.round(node.getBoundingClientRect().width - node.clientWidth));
    expect(track).toBe(extended ? 8 : 0);
  }
  if (extended) {
    if (mode === 'phone') {
      await swipeList(page, list);
    } else {
      await list.hover();
      await page.mouse.wheel(0, 2200);
    }
    await expect(option('Test model 30')).toBeInViewport();
    await capture('last-model');
    const search = page.getByRole(phone ? 'searchbox' : 'textbox', { name: '搜索模型' });
    await search.fill('mini');
    await expect(search).not.toHaveCSS('caret-color', 'rgba(0, 0, 0, 0)');
    await expect(list.getByRole(phone ? 'button' : 'menuitemradio')).toHaveCount(1);
    expect(await overflows()).toBe(false);
    await capture('search');
  }
  if (phone) await option('GPT-6 Mini').tap();
  else await option('GPT-6 Mini').click();
  if (!phone) await expect(page.getByRole('slider', { name: '推理强度' })).toBeDisabled();
  await expect(model).toHaveText(phone ? 'GPT-6 Mini · 低' : 'GPT-6 Mini低');
  await closePicker(page, ui, phone);
}

export async function dismissPicker(page: Page, ui: PickerControls, phone: boolean) {
  const { model, panel } = ui;
  await model.focus();
  await model.press('Enter');
  const choose = page.getByRole('button', { name: phone ? '设置模型' : '选择模型', exact: true });
  if (!phone) await expect(choose).toBeFocused();
  await choose.press('Enter');
  const list = page.getByRole(phone ? 'navigation' : 'menu', { name: '选择模型' });
  await expect(list).toBeVisible();
  if (phone) {
    await list.getByRole('button').first().press('Escape');
    await expect(list).toBeHidden();
    await expect(model).toHaveAttribute('aria-expanded', 'true');
    await choose.press('Escape');
  } else {
    const current = list.getByRole('menuitemradio', { checked: true });
    await expect(current).toBeFocused();
    await current.press('End');
    await expect(list.getByRole('menuitemradio').last()).toBeFocused();
    await page.keyboard.press('Escape');
  }
  await expect(model).toHaveAttribute('aria-expanded', 'false');
  await expect(model).toBeFocused();
  await expect(panel).toBeVisible();
}
