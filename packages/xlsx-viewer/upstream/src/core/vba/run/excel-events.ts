import type { CellRange } from '../../xlsx/address';
import { sameRange } from '../../xlsx/edit/range-math';
import { unionAreas } from './excel-areas';
import type { VbaHostObjects } from './host-objects';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaHostEvent } from './protocol';
import type { VbaWireObject } from './wire';

/** Explicit workbook commands, with a fresh ByRef Cancel for each attempt. */
export type VbaWorkbookEvent =
	| { readonly kind: 'BeforeSave'; readonly saveAsUI: boolean }
	| { readonly kind: 'AfterSave'; readonly success: boolean }
	| { readonly kind: 'BeforeClose' };

/** An editor action on the worksheet identified by its port or stable identity. */
export type VbaWorksheetEvent =
	| {
			readonly kind: 'Change' | 'SelectionChange';
			readonly sheet: object;
			readonly areas: readonly CellRange[];
	  }
	| { readonly kind: 'Activate' | 'Deactivate'; readonly sheet: object };

export function excelEvents(
	objects: VbaHostObjects,
	input: {
		sheets(): readonly VbaWorksheetPort[];
		activeSheet(): number;
		selection?(activeCell: boolean): CellRange | readonly CellRange[] | undefined;
	},
	workbook: () => VbaWireObject,
	worksheet: (sheet: VbaWorksheetPort) => VbaWireObject,
	multiple: (sheet: VbaWorksheetPort, areas: readonly CellRange[]) => VbaWireObject,
) {
	let enabled = true;
	// In a running macro the events travel with the current host reply. An editor
	// action has its own list so it never consumes the reply to an unrelated call.
	function emit(
		sheet: VbaWorksheetPort,
		kind: VbaWorksheetEvent['kind'],
		areas?: readonly CellRange[],
		out?: VbaHostEvent[],
	) {
		if (!enabled) return;
		const owner = () => worksheet(sheet);
		let target: VbaWireObject | undefined;
		const args = () => (areas ? [(target ??= multiple(sheet, areas))] : []);
		if (sheet.codeName) objects.notify(owner, kind, args, out);
		objects.notify(workbook, 'Sheet' + kind, () => [owner(), ...args()], out);
	}
	const selection = () => {
		const picked = input.selection?.(false);
		return picked && ('start' in picked ? [picked] : picked);
	};
	return {
		get enabled() {
			return enabled;
		},
		set enabled(value: boolean) {
			enabled = value;
		},
		changed: (sheet: VbaWorksheetPort, areas: readonly CellRange[]) => emit(sheet, 'Change', areas),
		select(sheet: VbaWorksheetPort, apply: () => void, areas: readonly CellRange[]) {
			if (!enabled || !objects.watching) return apply();
			const before = selection();
			apply();
			if (!enabled) return;
			const after = selection() ?? areas;
			if (
				before &&
				before.length === after.length &&
				before.every((r, i) => sameRange(r, after[i]!))
			)
				return;
			if (after.length) emit(sheet, 'SelectionChange', unionAreas(after));
		},
		switchSheet(apply: () => void) {
			if (!enabled || !objects.watching) return apply();
			const index = input.activeSheet();
			const before = input.sheets()[index];
			apply();
			if (!enabled) return;
			const next = input.activeSheet();
			if (index === next) return;
			const after = input.sheets()[next];
			if (before && after && (before.identity ?? before) === (after.identity ?? after)) return;
			if (before) emit(before, 'Deactivate');
			if (after) emit(after, 'Activate');
		},
		workbookEvents(action: VbaWorkbookEvent): readonly VbaHostEvent[] {
			if (!enabled || !objects.watching) return [];
			const out: VbaHostEvent[] = [];
			objects.notify(
				workbook,
				action.kind,
				() => {
					const cancel = { t: 'boolean', v: false } as const;
					switch (action.kind) {
						case 'BeforeSave':
							return [{ t: 'boolean', v: action.saveAsUI }, cancel];
						case 'AfterSave':
							return [{ t: 'boolean', v: action.success }];
						case 'BeforeClose':
							return [cancel];
					}
				},
				out,
			);
			return out;
		},
		worksheetEvents(action: VbaWorksheetEvent): readonly VbaHostEvent[] {
			if (!enabled || !objects.watching) return [];
			const sheet = input.sheets().find((s) => (s.identity ?? s) === action.sheet);
			if (!sheet || ('areas' in action && !action.areas.length)) return [];
			const out: VbaHostEvent[] = [];
			emit(sheet, action.kind, 'areas' in action ? unionAreas(action.areas) : undefined, out);
			return out;
		},
	};
}
