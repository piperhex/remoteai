import { expect, it } from 'vitest';
import { launcherBounds } from '../../../../../shared/chat/discovery/launcher';

const phone = { width: 393, height: 807, mobile: true, scale: 1 };
const button = { width: 104, height: 40 };
const desktop = { width: 1360, height: 890, mobile: false, scale: 1 };

it('leaves a single gap above phone tools, the notice or the navigation bar', () => {
  for (const [editor, reserved] of [['notes', 40], ['boards', 62], ['workbooks', 98], [undefined, 0]] as const) {
    const { x, y } = launcherBounds(phone, button, editor).place();
    expect(phone.width - x - button.width).toBe(16);
    expect(phone.height - y - button.height - reserved).toBe(16);
  }
  const large = launcherBounds({ ...phone, scale: 1.3 }, button, 'notes');
  expect(large.place().y).toBeCloseTo(phone.height - 46.8 - 16 - button.height);
  expect(launcherBounds(phone, button, 'mind-map').place().y).toBe(76);
});

it('keeps the desktop button clear of the horizontal scrollbar, board tools and narrow map controls', () => {
  const pos = launcherBounds(desktop, button, 'notes').place();
  expect(pos).toEqual({ x: 1232, y: 786 });
  const workbook = launcherBounds(desktop, button, 'workbooks').place();
  expect(desktop.height - workbook.y - button.height).toBe(98 + 16 + 16);
  const board = launcherBounds(desktop, button, 'boards').place();
  expect(desktop.height - board.y - button.height).toBe(62 + 16);
  expect(launcherBounds({ ...desktop, width: 940 }, button, 'mind-map').place().y).toBe(120);
});

it('keeps the whole measured button reachable and restores the preferred position after a resize', () => {
  const layout = launcherBounds(phone, button, 'notes');
  const saved = layout.fraction({ x: 102, y: 484 });
  const edge = layout.fraction({ x: -50, y: 2000 });
  expect(layout.place(edge)).toEqual({ x: 8, y: phone.height - 40 - button.height - 8 });
  for (const [width, height] of [[852, 393], [320, 260], [236, 90], [0, 0]]) {
    const larger = { width: 188, height: 50 };
    const next = launcherBounds({ ...phone, width, height }, larger, 'notes');
    const point = next.place(saved);
    expect(point.x).toBeGreaterThanOrEqual(0);
    expect(point.y).toBeGreaterThanOrEqual(0);
    expect(point.x).toBeLessThanOrEqual(Math.max(0, width - larger.width));
    expect(point.y).toBeLessThanOrEqual(Math.max(0, height - larger.height - 40));
    expect(next.fraction(point, saved).y).toBeCloseTo(saved.y);
  }
  expect(layout.place(saved).x).toBeCloseTo(102);
  expect(layout.place(saved).y).toBeCloseTo(484);
});
