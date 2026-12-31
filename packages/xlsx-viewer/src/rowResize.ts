import { editBridge, type EditorContext } from 'ooxml-core/xlsx/ui';
import type { GridView } from 'ooxml-ui/xlsx/grid/grid-view';
import { resizeTargets, toFileSize } from 'ooxml-ui/xlsx/grid/header-resize';
import { h, place } from 'ooxml-ui/xlsx/grid/dom';

/** Resizing from either the ribbon or the divider must include the visible draft.
 * Leave validation failures in the editor without applying the requested resize. */
export function commitRowDraft(ctx: EditorContext) {
  const editor = editBridge(ctx);
  return !editor.state().editing || editor.commit();
}

/** A draft may grow the row when committed. Keep the divider under the pointer by
 * measuring from the original edge, even when the press is a few pixels off it. */
export function resizeRow(view: GridView, index: number, down: PointerEvent) {
  const session = view.ctx.session();
  const sheet = view.sheetIndex();
  const start = view.geometry.rowY(index);
  const original = view.metrics.rowHeight(index);
  if (!session || !commitRowDraft(view.ctx)) return;

  const target = view.view;
  const guide = h(view.doc, 'div', 'xg-resize-guide');
  guide.style.borderTopWidth = '1px';
  target.append(guide);
  let size = original;
  const draw = () => place(guide, 0, start + size - 1, view.geometry.width, 0);
  draw();

  const controller = new AbortController();
  const options = { capture: true, signal: controller.signal };
  const end = (event: PointerEvent) => {
    if (event.pointerId !== down.pointerId) return;
    controller.abort();
    guide.remove();
    if (target.hasPointerCapture(down.pointerId)) target.releasePointerCapture(down.pointerId);
    // A click, including either half of a double-click, must not lock the height.
    if (event.type !== 'pointerup' || size === original || view.ctx.readOnly()) return;
    if (session !== view.ctx.session() || sheet !== view.sheetIndex()) return;
    const rows = resizeTargets(view, 'row', index);
    if (size === 0) session.setHidden(sheet, 'row', rows, true);
    else session.setRowHeight(sheet, rows, toFileSize(view, 'row', size));
  };
  target.setPointerCapture(down.pointerId);
  target.addEventListener('pointermove', event => {
    if (event.pointerId !== down.pointerId) return;
    size = Math.max(0, original + Math.round(event.clientY - down.clientY));
    draw();
  }, options);
  target.addEventListener('pointerup', end, options);
  target.addEventListener('pointercancel', end, options);
  target.addEventListener('lostpointercapture', end, options);
}
