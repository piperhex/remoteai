// Page Layout view clipboard: the view owns no clipboard code. It borrows the grid's clipboard (one
// code path for every view: payloads, paste modes, cut, undo) and adds only what is view specific:
// routing the browser's clipboard events and keys from the view's root, and where the marching
// ants and a range fall on the pages.
import {
	pageViewCellRect,
	type CellRange,
	type GridMetrics,
	type PageViewLayout,
	type PageViewRect,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import type { GridClipboard } from '../clipboard';

/** The part of `range` on each page, as one rectangle per page (pages split a range). */
export function pageRects(
	layout: PageViewLayout,
	metrics: GridMetrics,
	range: CellRange,
): PageViewRect[] {
	const rects: PageViewRect[] = [];
	for (const page of layout.pages) {
		const rows = page.rows.filter((r) => r >= range.start.row && r <= range.end.row);
		const cols = page.columns.filter((c) => c >= range.start.col && c <= range.end.col);
		if (!rows.length || !cols.length) continue;
		const a = pageViewCellRect(layout, metrics, page.number, rows[0]!, cols[0]!);
		const b = pageViewCellRect(layout, metrics, page.number, rows.at(-1)!, cols.at(-1)!);
		if (a && b)
			rects.push({ x: a.x, y: a.y, width: b.x + b.width - a.x, height: b.y + b.height - a.y });
	}
	return rects;
}

export interface PageLayoutClipboard {
	/** The grid's clipboard marquee on the active sheet, when one is shown. */
	marquee(): { range: CellRange } | undefined;
	/** Finds the grid's clipboard (it may be mounted again) and routes the root's events to it. */
	bind(): void;
	/**
	 * Escape ends the marquee; Ctrl+C and Ctrl+X copy and cut at the key press (a focused div that
	 * holds no text selection does not always fire a native copy, in WebKit and Firefox).
	 * Returns whether the key was handled.
	 */
	handleKey(event: KeyboardEvent): boolean;
	destroy(): void;
}

export function createPageLayoutClipboard(options: {
	ctx: EditorContext;
	root: HTMLElement;
	/** True while a cell or header editor inside the root owns the keyboard and clipboard. */
	busy: () => boolean;
	/** Repaints the selection layer (the marquee changed). */
	repaint: () => void;
}): PageLayoutClipboard {
	const { ctx, root, busy, repaint } = options;
	let clipboard: GridClipboard | undefined;
	let detach = () => {};
	return {
		marquee() {
			const shown = clipboard?.marquee();
			return shown && shown.sheet === ctx.activeSheet() ? shown : undefined;
		},
		bind() {
			const next = (ctx.grid() as { clipboard?: GridClipboard } | undefined)?.clipboard;
			if (next === clipboard) return;
			detach();
			clipboard = next;
			if (!next) return void (detach = () => {});
			const detachEvents = next.attach(root, (event) => event.target === root && !busy());
			const offMarquee = next.onMarquee(repaint);
			detach = () => {
				detachEvents();
				offMarquee();
			};
		},
		handleKey(event) {
			if (!clipboard) return false;
			if (event.key === 'Escape') {
				if (!clipboard.clearMarquee()) return false;
				event.preventDefault();
				return true;
			}
			const key = event.key.toLowerCase();
			if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
				if (key === 'c' || key === 'x') {
					event.preventDefault();
					void clipboard.writeSystem(key === 'x');
					return true;
				}
			}
			return false;
		},
		destroy() {
			detach();
			detach = () => {};
			clipboard = undefined;
		},
	};
}
