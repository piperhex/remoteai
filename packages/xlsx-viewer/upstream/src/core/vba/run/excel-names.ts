import { normalizeRange, quoteSheetName, type CellRange } from '../../xlsx/address';
import type { DefinedName } from '../../xlsx/model';
import { fixedTarget, uniqueDefinedName } from '../../xlsx/named-range';
import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeCollection, officeGetters, officeItem, officeText } from './office';
import type { VbaWorksheetPort } from './office-excel';
import type { VbaWireObject, VbaWireValue } from './wire';

interface NameHost {
	readonly names?: (() => readonly DefinedName[]) | undefined;
	sheets(): readonly VbaWorksheetPort[];
}

function localRange(entry: DefinedName) {
	const target = fixedTarget(entry.formula);
	if (!target || target.prefix.book !== undefined) throw new VbaHostError(1004);
	return { sheet: target.prefix.sheet.toLowerCase(), area: normalizeRange(target.ref) };
}

/** Range("Name") is scoped to the receiving worksheet. A workbook-scoped
 * name on another sheet must be accessed through its RefersToRange object. */
export function namedArea(host: NameHost, sheet: VbaWorksheetPort, name: string) {
	if (!host.names || name.length > 255) return;
	const index =
		sheet.index === undefined
			? host.sheets().findIndex((s) => (s.identity ?? s) === (sheet.identity ?? sheet))
			: sheet.index - 1;
	if (index < 0) throw new VbaHostError(1004);
	const entry = uniqueDefinedName(host.names(), index, name);
	if (!entry) return;
	const target = localRange(entry);
	if (target.sheet === sheet.name.toLowerCase()) return target.area;
}

interface Bindings {
	application(): VbaWireObject;
	workbook(): VbaWireObject;
	worksheet(sheet: VbaWorksheetPort): VbaWireObject;
	range(sheet: VbaWorksheetPort, area: CellRange): VbaWireObject;
}

/** Names are read on demand, including hidden and sheet-local entries.
 * A handle cannot silently follow a deleted name to a newly created one. */
export function excelNames(objects: VbaHostObjects, host: NameHost, bindings: Bindings) {
	function items(scope?: VbaWorksheetPort) {
		if (!host.names) throw new VbaHostError(438);
		const sheets = host.sheets();
		const byIndex = new Map(sheets.map((sheet, i) => [(sheet.index ?? i + 1) - 1, sheet]));
		return host.names().flatMap((entry) => {
			const local = entry.localSheet === undefined ? undefined : byIndex.get(entry.localSheet);
			if (entry.localSheet !== undefined && !local) return [];
			if (scope && (!local || (local.identity ?? local) !== (scope.identity ?? scope))) return [];
			const name = local ? `${quoteSheetName(local.name)}!${entry.name}` : entry.name;
			return [{ name, entry, local }];
		});
	}
	type Item = ReturnType<typeof items>[number];
	function wrap(item: Item) {
		const current = () => {
			const next = items(item.local).find(({ entry }) => entry === item.entry);
			if (!next) throw new VbaHostError(1004);
			return next;
		};
		const refersTo = () => officeText('=' + current().entry.formula.replace(/^=/, ''));
		return objects.add('Name', {
			get: officeGetters({
				Application: bindings.application,
				Parent: () => {
					const { local } = current();
					return local ? bindings.worksheet(local) : bindings.workbook();
				},
				Name: () => officeText(current().name),
				Comment: () => officeText(current().entry.comment ?? ''),
				Visible: () => ({ t: 'boolean', v: !current().entry.hidden }),
				RefersTo: refersTo,
				Value: refersTo,
				RefersToRange: () => {
					const target = localRange(current().entry);
					const sheets = host.sheets().filter((sheet) => sheet.name.toLowerCase() === target.sheet);
					if (sheets.length !== 1) throw new VbaHostError(1004);
					return bindings.range(sheets[0]!, target.area);
				},
			}),
		});
	}
	return (scope?: VbaWorksheetPort) => {
		const entries = () => items(scope);
		const pick = ([index]: readonly VbaWireValue[]) => {
			if (index?.t !== 'string') return officeItem(entries(), index, wrap, 1004);
			const key = index.v.toLowerCase();
			const matches = entries().filter(
				({ name, entry, local }) =>
					key === name.toLowerCase() ||
					(scope && key === entry.name.toLowerCase()) ||
					(local && key === `${local.name}!${entry.name}`.toLowerCase()),
			);
			if (matches.length !== 1) throw new VbaHostError(1004);
			return wrap(matches[0]!);
		};
		return (args: readonly VbaWireValue[]) =>
			args[0] && args[0].t !== 'missing'
				? pick(args)
				: officeCollection(objects, 'Names', entries, wrap, { getters: { Item: pick } });
	};
}
