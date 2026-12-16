import type { SheetState, Worksheet } from '../../xlsx/model';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeCollection, officeGetters, officeItem, officeLong, officeText } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

export const sheetTypes = {
	xlWorksheet: -4167,
	xlChart: -4109,
	xlDialogSheet: -4116,
	xlExcel4MacroSheet: 3,
	xlExcel4IntlMacroSheet: 4,
};

export interface CarriedTab {
	readonly identity: object;
	readonly name: string;
	readonly index: number;
	readonly state: SheetState;
	readonly codeName: string | undefined;
	readonly kind: Worksheet['carriedKind'];
}

export function sheetVisibility(state?: SheetState) {
	return officeLong(state === 'veryHidden' ? 2 : state === 'hidden' ? 0 : -1);
}

/** Keep workbook order for Sheets, even when a tab has no editable grid. */
export function excelSheets(
	objects: VbaHostObjects,
	input: {
		sheets(): readonly VbaWorksheetPort[];
		carriedTabs?(): readonly CarriedTab[];
		activeTab?(): number;
		activeSheet(): number;
		codeName?(): string;
	},
	worksheet: (sheet: VbaWorksheetPort) => VbaWireObject,
	workbook: () => VbaWireObject,
	application: () => VbaWireObject,
) {
	const handles = new WeakMap<object, VbaWireObject>();
	const carried = () => input.carriedTabs?.() ?? [];
	const tabs = () =>
		[
			...input
				.sheets()
				.map((sheet, i) => ({ name: sheet.name, index: sheet.index ?? i + 1, sheet })),
			...carried().map((sheet) => ({ name: sheet.name, index: sheet.index, sheet })),
		].sort((a, b) => a.index - b.index);
	const charts = () => carried().filter((tab) => tab.kind === 'chart');
	const wrap = (sheet: CarriedTab | VbaWorksheetPort) => {
		const key = sheet.identity ?? sheet;
		const previous = handles.get(key);
		if (previous?.id && objects.has(previous.id)) return previous;
		const handle =
			'kind' in sheet
				? objects.add(sheet.kind === 'chart' ? 'Chart' : 'Sheet', {
						get: officeGetters({
							Application: application,
							Parent: workbook,
							Index: () => officeLong(sheet.index),
							Name: () => officeText(sheet.name),
							CodeName: () => officeText(sheet.codeName ?? ''),
							Visible: () => sheetVisibility(sheet.state),
							Type: () => {
								switch (sheet.kind) {
									case 'chart':
										return officeLong(sheetTypes.xlChart);
									case 'dialog':
										return officeLong(sheetTypes.xlDialogSheet);
									case 'macro':
										return officeLong(sheetTypes.xlExcel4MacroSheet);
									case 'intlMacro':
										return officeLong(sheetTypes.xlExcel4IntlMacroSheet);
									default:
										throw new VbaHostError(438);
								}
							},
						}),
					})
				: worksheet(sheet);
		handles.set(key, handle);
		return handle;
	};
	function collection<T extends { name: string }>(
		name: string,
		items: () => readonly T[],
		make: (entry: T) => VbaWireObject,
	) {
		const all = officeCollection(objects, name, items, make, {
			getters: { Application: application, Parent: workbook },
		});
		return ([index]: readonly VbaWireValue[]) =>
			index && index.t !== 'missing' ? officeItem(items(), index, make) : all;
	}
	return {
		wrap,
		getters: {
			Sheets: collection('Sheets', tabs, (tab) => wrap(tab.sheet)),
			Charts: collection('Charts', charts, wrap),
			Worksheets: collection('Worksheets', input.sheets, wrap),
			ActiveSheet: () => {
				const sheet = input.activeTab
					? tabs()[input.activeTab()]?.sheet
					: input.sheets()[input.activeSheet()];
				if (!sheet) throw new VbaHostError(91);
				return wrap(sheet);
			},
		},
		documentObject(name: string, cls: string) {
			const key = name.toLowerCase();
			const own = (input.codeName?.() ?? 'ThisWorkbook').toLowerCase() === key;
			const matches = tabs().filter(({ sheet }) => sheet.codeName?.toLowerCase() === key);
			if (own) return cls === 'Workbook' && !matches.length ? workbook() : undefined;
			const sheet = matches[0]?.sheet;
			if (!sheet || matches.length !== 1) return undefined;
			if ('kind' in sheet)
				return cls === 'Chart' && sheet.kind === 'chart' ? wrap(sheet) : undefined;
			return cls === 'Worksheet' ? wrap(sheet) : undefined;
		},
	};
}
