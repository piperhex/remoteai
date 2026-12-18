import { devices, expect, test, webkit, type Locator, type Page } from '@playwright/test';
import { action, capture, compareMenus, folder, node, submit } from './library-gestures';
import { closeLibraryFile, navigationButton } from './library-navigation';
import { child, setup, tools, top, visit } from './library-support';
import { editor as map, editTitle, waitForFiles } from './mind-map-support';
import * as notes from './notes-support';
import * as books from './workbooks-support';
import * as boards from './boards-support';

const files = {
  ...tools, notes: { title: '笔记', name: '发布会纪要', create: '新建笔记' },
};
const back = { notes: '返回笔记列表', workbooks: '返回工作簿列表', 'mind-map': '返回导图列表', boards: '返回画板列表' };
type Kind = keyof typeof files;
type Options = { mode: notes.Mode; dark: boolean };
const panel = (page: Page) => page.locator('.notes-library');
const workspace = (page: Page) => page.locator('.notes-workspace:visible');

async function start(page: Page, kind: Kind, options: Options) {
  const { mode, dark } = options;
  const size = dark ? 18 : 14;
  if (kind === 'notes') {
    const cloud = new notes.Directory();
    cloud.tree = { revision: 0, folders: [], placements: [] };
    await notes.startNotes(page, { cloud, mode, size, dark });
    await notes.visit(page, mode);
  } else {
    await setup(page, kind, { mode, size, dark });
    await visit(page, kind, mode);
  }
  await folder(page, top);
  await folder(page, child, top);
  const { create, name } = files[kind];
  await action(page, child, create);
  if (kind === 'notes') {
    await notes.title(page).fill(name);
    await expect(notes.body(page)).toBeVisible({ timeout: 15000 });
    await notes.body(page).click();
    await page.keyboard.insertText('确认展台、议程和来宾名单。');
  } else if (kind === 'boards') {
    await boards.title(page).fill(name);
    await boards.ready(page);
    await boards.draw(page);
    await expect.poll(() => boards.elements(page, name)).toEqual(['rectangle']);
  } else if (kind === 'workbooks') {
    await books.ready(page, name);
    await books.edit(page, 'A1', '120');
    await books.edit(page, 'A2', '80');
    await books.select(page, 'A3');
  } else {
    await submit(page, name);
    await expect(map(page).locator('#sheets button').first()).toBeAttached();
    await map(page).locator('#templates [data-layout=right]').click();
    await editTitle(page, '发布流程');
  }
}

// Compare both edges of the drawn rectangle relative to the viewport center, including after a rapid resize.
function drawingEdges(page: Page) {
  return boards.editor(page).locator('canvas.static').evaluate((canvas: HTMLCanvasElement) => {
    const { width, height, clientWidth } = canvas;
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data;
    let left = width;
    let right = -1;
    for (let i = 0; i < pixels.length; i += 4) {
      if (Math.abs(pixels[i] - pixels[0]) < 32 && Math.abs(pixels[i + 3] - pixels[3]) < 32) continue;
      const x = i / 4 % width;
      left = Math.min(x, left);
      right = Math.max(x, right);
    }
    return [left, right].map(x => (x / width - 0.5) * clientWidth);
  });
}

async function trackDrawing(page: Page) {
  const edges = await drawingEdges(page);
  expect(edges[1] - edges[0]).toBeGreaterThan(60);
  return async () => {
    await expect.poll(async () => {
      const current = await drawingEdges(page);
      return Math.max(...current.map((x, i) => Math.abs(x - edges[i])));
    }).toBeLessThan(3);
    await expect(boards.editor(page).locator('.scroll-back-to-content')).toBeHidden();
  };
}

async function prepareDraft(page: Page, kind: Kind) {
  if (kind === 'workbooks') {
    const formula = books.formula(page);
    await formula.fill('=SUM(A1:A2)');
    return async () => {
      await expect(formula).toBeFocused();
      await expect(formula).toHaveValue('=SUM(A1:A2)');
    };
  }
  if (kind === 'mind-map') {
    const editor = map(page);
    await editor.locator('.me-root .me-tpc').click();
    await page.keyboard.press('Control+=');
    const zoom = await editor.locator('#zoom').textContent();
    await editor.locator('#edit').click();
    const topic = editor.locator('#input-box');
    await topic.fill('春季发布会');
    const offset = () => topic.evaluate(node => node.getBoundingClientRect().x - innerWidth / 2);
    const left = await offset();
    return async () => {
      await expect(topic).toBeFocused();
      await expect(topic).toHaveText('春季发布会');
      await expect(editor.locator('#zoom')).toHaveText(zoom!);
      await expect.poll(async () => Math.abs(await offset() - left)).toBeLessThan(2);
    };
  }
  if (kind === 'notes') {
    const body = notes.body(page);
    await body.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('Shift+ArrowRight');
    return async () => {
      await expect(body).toContainText('确认展台');
      expect(await body.evaluate(() => window.getSelection()?.toString())).toBe('确');
    };
  }
  const verifyDrawing = await trackDrawing(page);
  return async () => {
    await verifyDrawing();
    await expect(boards.title(page)).toHaveValue(files.boards.name);
    await expect.poll(() => boards.elements(page, files.boards.name)).toEqual(['rectangle']);
  };
}

async function checkBoardSize(page: Page) {
  const board = boards.editor(page);
  const canvas = board.locator('canvas.interactive');
  // The embedded canvas and its responsive toolbars update after the parent changes width.
  await expect.poll(() => canvas.evaluate(el => Math.abs(el.clientWidth - innerWidth))).toBeLessThan(2);
  // The compact tool strip must also switch back after the list returns, without requiring a canvas click.
  await expect.poll(() => board.locator('.excalidraw').first().evaluate(el => {
    const compact = innerWidth < 730 || (innerHeight < 500 && innerWidth < 1000);
    return el.classList.contains('excalidraw--mobile') === compact;
  })).toBe(true);
  const tools = board.locator('.App-toolbar:has([data-testid="toolbar-rectangle"])').first();
  await expect(tools).toBeInViewport({ ratio: 0.99 });
}

async function checkState(page: Page, button: Locator, expanded: boolean) {
  const label = expanded ? '收起文件列表' : '展开文件列表';
  await expect(button).toHaveAccessibleName(label);
  await expect(button).toHaveAttribute('title', label);
  await expect(button).toHaveAttribute('aria-expanded', String(expanded));
  await expect(button).toBeInViewport({ ratio: 1 });
  await expect(panel(page)).toBeVisible({ visible: expanded });
  if (await workspace(page).locator('.boards-editor').count()) await checkBoardSize(page);
  const box = (await workspace(page).boundingBox())!;
  const point = (await button.boundingBox())!;
  expect(point.x - box.x).toBeLessThan(32);
  expect(point.y - box.y).toBeLessThan(32);
  return box;
}

async function checkWide(page: Page, kind: Kind, label: string) {
  const { name } = files[kind];
  const search = panel(page).getByRole('searchbox');
  await search.fill(name.slice(0, 2));
  await expect(node(page, name)).toHaveAttribute('aria-level', '3');
  const button = await navigationButton(page);
  const before = await checkState(page, button, true);
  const sidebar = (await panel(page).boundingBox())!;
  const frame = await workspace(page).locator('iframe').elementHandle();
  const verifyDraft = await prepareDraft(page, kind);
  await capture(page, label + '-expanded');
  await button.click();
  const after = await checkState(page, button, false);
  expect(after.width).toBeCloseTo(before.width + sidebar.width, 0);
  expect(after.x).toBeCloseTo(sidebar.x, 0);
  await verifyDraft();
  await capture(page, label + '-collapsed');
  await button.click();
  expect(await checkState(page, button, true)).toEqual(before);
  await verifyDraft();
  await expect(search).toHaveValue(name.slice(0, 2));
  await expect(node(page, name)).toHaveAttribute('aria-selected', 'true');
  if (kind === 'mind-map' || kind === 'workbooks') await page.keyboard.press('Enter');
  if (kind === 'workbooks') await expect.poll(() => books.cells(page, ['A3'])).toEqual([200]);
  if (kind === 'mind-map') await expect(map(page).locator('.me-root .text')).toHaveText('春季发布会');
  await search.clear();
  await button.press('Enter');
  await checkState(page, button, false);
  await button.tap();
  await checkState(page, button, true);
  expect(await frame.evaluate(element => element.isConnected)).toBe(true);
  await expect(node(page, name)).toHaveAttribute('aria-level', '3');
  await capture(page, label + '-restored');
  await compareMenus(page, name, label + '-file');
}

async function checkPhone(page: Page, kind: Kind, label: string) {
  const button = await navigationButton(page);
  await expect(button).toHaveAccessibleName(back[kind]);
  expect(await button.getAttribute('aria-expanded')).toBeNull();
  await expect(panel(page)).toHaveCount(0);
  await capture(page, label + '-back');
  await button.tap();
  if (kind === 'mind-map') await waitForFiles(page);
  await expect(node(page, files[kind].name)).toHaveAttribute('aria-level', '3');
  await capture(page, label + '-list');
}

for (const mode of ['local', 'remote', 'web', 'phone'] as const) {
  const phone = mode === 'phone';
  test.describe('file sidebar ' + mode, () => {
    test.use({ hasTouch: true, isMobile: phone });
    for (const dark of [false, true]) for (const kind of ['notes', 'workbooks', 'mind-map', 'boards'] as const) {
      const label = kind + '-' + mode + (dark ? '-dark-18' : '-light-14');
      test(label, async ({ page }) => {
        const errors: string[] = [];
        page.on('pageerror', error => errors.push(error.message));
        const desktop = dark ? { width: 1050, height: 810 } : { width: 1440, height: 940 };
        await page.setViewportSize(phone ? { width: 393, height: 820 } : desktop);
        await start(page, kind, { mode, dark });
        if (phone) await checkPhone(page, kind, label);
        else {
          await checkWide(page, kind, label);
          await closeLibraryFile(page);
          await expect(panel(page)).toBeVisible();
          await expect(page.locator('.notes-welcome:visible')).toBeVisible();
        }
        expect(errors).toEqual([]);
      });
    }
  });
}

async function verifyOfflineLabels(page: Page, button: Locator) {
  await page.context().setOffline(true);
  for (const [language, hide, show] of [
    ['en', 'Collapse file list', 'Expand file list'],
    ['ja', 'ファイル一覧を折りたたむ', 'ファイル一覧を展開'],
    ['ru', 'Свернуть список файлов', 'Развернуть список файлов'],
    ['unavailable', '收起文件列表', '展开文件列表'],
  ]) {
    await page.evaluate(value => {
      const key = 'codex-switch.web.language.v1';
      localStorage.setItem(key, value);
      window.dispatchEvent(new StorageEvent('storage', { key, newValue: value }));
    }, language);
    await expect(button).toHaveAccessibleName(show);
    await button.click();
    await expect(button).toHaveAccessibleName(hide);
    await button.click();
    await expect(button).toHaveAccessibleName(show);
  }
  await page.context().setOffline(false);
}

for (const kind of ['notes', 'workbooks', 'mind-map', 'boards'] as const) {
  if (process.env.LIBRARY_WEBKIT) test(kind + ' returns to its nested list on iPhone WebKit', async () => {
    const browser = await webkit.launch();
    try {
      const page = await browser.newPage({ ...devices['iPhone 13'], locale: 'zh-CN' });
      await start(page, kind, { mode: 'phone', dark: true });
      await checkPhone(page, kind, kind + '-webkit-dark-18');
    } finally { await browser.close(); }
  });

  test(kind + ' restores phone Back and desktop navigation across resizes', async ({ page }) => {
    await start(page, kind, { mode: 'web', dark: false });
    const verifyDrawing = kind === 'boards' ? await trackDrawing(page) : undefined;
    const button = await navigationButton(page);
    await checkState(page, button, true);
    await button.click();
    await checkState(page, button, false);
    await verifyOfflineLabels(page, button);
    await page.setViewportSize({ width: 393, height: 820 });
    await expect(button).toHaveAccessibleName(back[kind]);
    await expect(panel(page)).toBeHidden();
    if (kind === 'notes') await expect(notes.body(page)).toContainText('确认展台');
    if (kind === 'boards') await checkBoardSize(page);
    await verifyDrawing?.();
    await capture(page, kind + '-phone-light-14-resize');
    await page.setViewportSize({ width: 861, height: 820 });
    await checkState(page, button, true);
    await expect(node(page, files[kind].name)).toHaveAttribute('aria-selected', 'true');
    if (kind === 'notes') await expect(notes.body(page)).toContainText('确认展台');
    await verifyDrawing?.();
    await capture(page, kind + '-web-light-14-narrow');
    await button.click();
    await checkState(page, button, false);
    await page.setViewportSize({ width: 393, height: 820 });
    await expect(button).toHaveAccessibleName(back[kind]);
    await button.click();
    await expect(node(page, files[kind].name)).toBeVisible();
  });
}

for (const kind of ['workbooks', 'mind-map'] as const) {
  test(kind + ' dismisses an open file menu when hiding the list from the editor', async ({ page }) => {
    await start(page, kind, { mode: 'local', dark: false });
    const button = await navigationButton(page);
    const menu = page.locator('.notes-file-menu:visible');
    if (kind === 'mind-map') await page.locator('.map-options').click();
    else await panel(page).locator('.notes-row[aria-current=true]').click({ button: 'right' });
    await expect(menu.getByRole('menuitem', { name: '关闭文件' })).toBeVisible();
    await button.click();
    await checkState(page, button, false);
    await expect(menu).toHaveCount(0);
    await button.click();
    await checkState(page, button, true);
    await expect(menu).toHaveCount(0);
  });
}

async function panDrawing(page: Page, distance: number) {
  const canvas = boards.editor(page).locator('canvas.interactive');
  const before = await drawingEdges(page);
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width * 0.35;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x + distance, y, { steps: 8 });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(async () => (await drawingEdges(page))[0] - before[0]).toBeGreaterThan(distance - 4);
}

test('a board only offers to recenter when the sidebar puts the drawing out of view', async ({ page }) => {
  await start(page, 'boards', { mode: 'web', dark: false });
  const button = await navigationButton(page);
  const recenter = boards.editor(page).locator('.scroll-back-to-content');
  await button.click();
  const wide = await checkState(page, button, false);
  const [left] = await drawingEdges(page);
  // Leave a strip in view that only fits while the list is hidden.
  await panDrawing(page, Math.round(wide.width / 2 - left - 70));
  await expect(recenter).toBeHidden();
  await button.click();
  await checkState(page, button, true);
  await expect(recenter).toBeVisible();
  await recenter.click();
  await expect(recenter).toBeHidden();
  await expect.poll(async () => {
    const [left, right] = await drawingEdges(page);
    return left < 0 && right > 0 && Math.abs(left + right) < 5;
  }).toBe(true);
});

test('rapid toggles keep a zoomed and panned drawing in place', async ({ page }) => {
  await start(page, 'boards', { mode: 'web', dark: false });
  const button = await navigationButton(page);
  const board = boards.editor(page);
  await board.locator('.zoom-in-button').click();
  await expect(board.locator('.reset-zoom-button')).toHaveText('110%');
  await panDrawing(page, 64);
  const verifyDrawing = await trackDrawing(page);
  // Resize on consecutive frames, without waiting for the embedded editor between clicks.
  await button.evaluate(async element => {
    for (let i = 0; i < 15; i++) {
      await new Promise(requestAnimationFrame);
      (element as HTMLButtonElement).click();
    }
  });
  await checkState(page, button, false);
  await verifyDrawing();
  await button.click();
  await checkState(page, button, true);
  await verifyDrawing();
  await expect(board.locator('.reset-zoom-button')).toHaveText('110%');
});

test('toggling a board preserves the drawing and its undo history', async ({ page }) => {
  await start(page, 'boards', { mode: 'web', dark: false });
  const button = await navigationButton(page);
  const tools = boards.editor(page);
  const contents = () => boards.elements(page, files.boards.name);
  await button.click();
  await checkState(page, button, false);
  await tools.getByTestId('button-undo').click();
  await expect.poll(contents).toEqual([]);
  await button.click();
  await checkState(page, button, true);
  await tools.getByTestId('button-redo').click();
  await expect.poll(contents).toEqual(['rectangle']);
});

test('a closed workbook restores a collapsed list and its folder selection', async ({ page }) => {
  await start(page, 'workbooks', { mode: 'local', dark: true });
  const button = await navigationButton(page);
  await button.click();
  await checkState(page, button, false);
  await books.frame(page).locator('.more').click();
  await books.frame(page).locator('[data-action=back]').click();
  await expect(node(page, files.workbooks.name)).toBeVisible();
  await expect(page.locator('.workbook-welcome')).toBeVisible();
  await node(page, files.workbooks.name).locator('.notes-row').click();
  await books.ready(page, files.workbooks.name);
  await checkState(page, button, true);
});

test('opening the list restores its scroll position and nested folder state', async ({ page }) => {
  const cloud = new notes.Directory();
  cloud.tree = { revision: 0, folders: [], placements: [] };
  await notes.startNotes(page, { mode: 'local', cloud });
  await notes.visit(page, 'local');
  await folder(page, top);
  await folder(page, child, top);
  await notes.create(page);
  await expect(node(page, child)).toBeVisible();
  cloud.seed(32);
  await notes.sync(page);
  const list = panel(page).getByRole('tree');
  await expect(list.getByRole('treeitem')).toHaveCount(35);
  await list.hover();
  await page.mouse.wheel(0, 4800);
  const last = list.getByRole('treeitem').last();
  await expect(last).toBeInViewport({ ratio: .98 });
  const before = await list.evaluate(el => el.scrollTop);
  expect(before).toBeGreaterThan(0);
  const button = await navigationButton(page);
  await button.click();
  await checkState(page, button, false);
  await button.click();
  await checkState(page, button, true);
  await expect(last).toBeInViewport({ ratio: .98 });
  expect(await list.evaluate(el => el.scrollTop)).toBe(before);
  await expect(node(page, top)).toHaveAttribute('aria-expanded', 'true');
  await capture(page, 'notes-local-light-14-scroll');
});
