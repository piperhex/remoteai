// Per-view zoom of a sheet view. Excel keeps one zoom for each of Normal, Page Layout and Page
// Break Preview (`zoomScaleNormal`, `zoomScalePageLayoutView`, `zoomScaleSheetLayoutView`) and
// `zoomScale` repeats the one of the view shown. Measured with Excel COM: a view never zoomed
// opens at 100% (Normal, Page Layout) or 60% (Page Break Preview).
import type { SheetView, SheetViewKey, SheetViewMode } from './model';

export const VIEW_ZOOM_DEFAULT: Readonly<Record<SheetViewKey, number>> = {
	normal: 100,
	pageLayout: 100,
	pageBreakPreview: 60,
};

/** The `sheetView` attribute that holds each view's zoom. */
export const VIEW_ZOOM_ATTRIBUTE: Readonly<Record<SheetViewKey, string>> = {
	normal: 'zoomScaleNormal',
	pageLayout: 'zoomScalePageLayoutView',
	pageBreakPreview: 'zoomScaleSheetLayoutView',
};

export const ZOOM_MIN = 10;
export const ZOOM_MAX = 400;
/** A zoom clamped to Excel's 10 to 400 percent; a value that is not a number is the default. */
export const clampZoom = (value: number, fallback = 100): number =>
	Number.isFinite(value) ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(value))) : fallback;

export const VIEW_KEYS: readonly SheetViewKey[] = ['normal', 'pageLayout', 'pageBreakPreview'];

export const viewKeyOf = (mode: SheetViewMode | undefined): SheetViewKey => mode ?? 'normal';

/** The zoom of any view of `view`: the shown one is `zoom`, the others come from `otherZooms`. */
export function zoomOfView(view: SheetView, key: SheetViewKey): number {
	if (key === viewKeyOf(view.mode)) return view.zoom;
	return view.otherZooms?.[key] ?? VIEW_ZOOM_DEFAULT[key];
}

/**
 * Switches `view` to `mode` in place: the zoom of the view being left is kept in `otherZooms` and
 * the new view's own zoom (or its default) becomes `zoom`.
 */
export function switchViewMode(view: SheetView, mode: SheetViewMode | undefined): void {
	const from = viewKeyOf(view.mode);
	const to = viewKeyOf(mode);
	if (from === to) return;
	const others = { ...view.otherZooms };
	others[from] = clampZoom(view.zoom);
	view.zoom = clampZoom(others[to] ?? VIEW_ZOOM_DEFAULT[to], VIEW_ZOOM_DEFAULT[to]);
	delete others[to];
	if (Object.keys(others).length) view.otherZooms = others;
}

/** The part of a sheet view Excel changes without an undo step or a dirty workbook. */
export interface ViewStatePatch {
	zoom?: number;
	mode?: SheetViewMode | undefined;
}

/** Applies a zoom and/or view switch to `view` in place (the view switch first, then the zoom). */
export function applyViewState(view: SheetView, patch: ViewStatePatch): void {
	if ('mode' in patch) {
		switchViewMode(view, patch.mode);
		if (patch.mode) view.mode = patch.mode;
		else delete view.mode;
	}
	if (patch.zoom !== undefined) view.zoom = clampZoom(patch.zoom);
}
