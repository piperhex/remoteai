import type JSZip from 'jszip';
import { deepEqual } from '../../opc/model-equality';
import type { Workbook } from '../model';
import { nearestVisible } from '../workbook';
import { RT } from './ids';
import { Cursor, readRecords, type XlsbRecord } from './records';
import type { BinaryPackage } from './source';
import { STATES } from './workbook';
import { dimensions, type DimensionEdits } from './write-dimensions';
import { panesChanged, type PaneEdit } from './write-panes';
import { view } from './write-style-pool';
import {
	calculation,
	comparableSheet,
	patchTab,
	refuseSettings,
	withoutEdits,
	type TabEdit,
} from './write-view';

export interface LayoutEdits extends DimensionEdits {
	panes?: PaneEdit;
}

/** Compute settings edits against the source records. The remaining model
 * still goes through the full binary cell comparison before anything is written. */
export function binarySettings(base: Workbook, book: Workbook) {
	if (base.sheets.length !== book.sheets.length) refuseSettings();
	const tabs = new Map<number, TabEdit>();
	const tab = (i: number) => {
		let edit = tabs.get(i);
		if (!edit) {
			const before = base.sheets[i];
			const after = book.sheets[i];
			if (!before || !after) refuseSettings();
			edit = { before, after, selected: new Map() };
			tabs.set(i, edit);
		}
		return edit;
	};
	const visibility = new Set<number>();
	const layout = new Map<number, LayoutEdits>();
	const comparable = withoutEdits(base, book, ['refMode', 'calcMode', 'iterate']);
	comparable.sheets = book.sheets.map((sheet, i) => {
		const old = base.sheets[i]!;
		if (old.state !== sheet.state) {
			if (base.structureLocked || !STATES.includes(sheet.state)) refuseSettings();
			visibility.add(i);
			if (sheet.state !== 'visible') tab(i);
		}
		if (!deepEqual(old.tabColor, sheet.tabColor) || !deepEqual(old.view, sheet.view)) tab(i);
		const result = comparableSheet(old, sheet);
		const size = dimensions(old, sheet);
		const panes = panesChanged(old.view, sheet.view);
		if (size || panes) {
			layout.set(i, {
				rows: size?.rows ?? new Map(),
				...(size?.columns && { columns: size.columns }),
				...(panes && { panes: { before: old.view, after: sheet.view } }),
			});
			result.rowInfo = old.rowInfo;
			result.columns = old.columns;
		}
		return result;
	});
	const switchTab = book.activeSheet !== base.activeSheet;
	const move = switchTab || visibility.size > 0;
	const calc =
		base.refMode !== book.refMode ||
		base.calcMode !== book.calcMode ||
		!deepEqual(base.iterate, book.iterate) ||
		(book.fullCalcOnLoad && !base.fullCalcOnLoad);
	const changed = !!(move || calc || tabs.size || layout.size);

	function updateWindows(records: readonly XlsbRecord[], source: BinaryPackage): void {
		// The window and bundle records count *all* tabs. Match projected sheets
		// to their original identities without assigning an opaque tab to a grid.
		const bundles = records.filter(({ type }) => type === RT.bundleSh);
		const positions = source.tabPositions ?? new Map(bundles.map((_, i) => [i, i]));
		const ordinals: number[] = [];
		if (positions.size !== book.sheets.length || book.sheets[book.activeSheet]?.state !== 'visible')
			refuseSettings();
		for (const [ordinal, { data }] of bundles.entries()) {
			const i = positions.get(ordinal);
			if (i === undefined) continue;
			if (i !== ordinals.length) refuseSettings();
			ordinals.push(ordinal);
			const original = base.sheets[i]!;
			const cursor = new Cursor(data, source.main);
			if (STATES[cursor.u32()] !== original.state || cursor.u32() !== original.sheetId)
				refuseSettings();
			cursor.nullableWide();
			if (cursor.wide() !== original.name) refuseSettings();
			if (visibility.has(i)) view(data).setUint32(0, STATES.indexOf(book.sheets[i]!.state), true);
		}
		if (ordinals.length !== book.sheets.length) refuseSettings();
		const windows = records.filter(({ type }) => type === RT.bookView);
		if (!windows.length && switchTab) refuseSettings();
		const hiddenByEdit = (i: number | undefined): i is number =>
			i !== undefined && visibility.has(i) && book.sheets[i]?.state !== 'visible';
		for (const [id, { data }] of windows.entries()) {
			if (data.length < 28) refuseSettings();
			const window = view(data);
			const first = window.getUint32(20, true);
			const prior = window.getUint32(24, true);
			if (prior >= bundles.length || first >= bundles.length) refuseSettings();
			const current = positions.get(prior);
			const left = positions.get(first);
			const active =
				!id && switchTab
					? ordinals[book.activeSheet]!
					: hiddenByEdit(current)
						? ordinals[nearestVisible(book, current)]!
						: prior;
			if (active !== prior) {
				const target = positions.get(active);
				if (current === undefined || target === undefined) refuseSettings();
				window.setUint32(24, active, true);
				tab(current).selected.set(id, false);
				tab(target).selected.set(id, true);
			}
			if (hiddenByEdit(left))
				window.setUint32(20, Math.min(active, ordinals[nearestVisible(book, left)]!), true);
			else if (active !== prior && active < first) window.setUint32(20, active, true);
		}
	}

	async function apply(
		zip: JSZip,
		source: BinaryPackage,
		parts: Map<string, Uint8Array>,
		stale: boolean,
	): Promise<void> {
		const { main, limits } = source;
		const max = limits.maxXmlElements;
		const copy = async (path: string) => {
			const existing = parts.get(path);
			if (existing) return existing;
			const bytes = await zip.file(path)?.async('uint8array');
			if (!bytes) refuseSettings();
			return new Uint8Array(bytes);
		};
		if (move || stale || calc) {
			const bytes = await copy(main);
			const records = readRecords(bytes, main, max);
			if (move) updateWindows(records, source);
			if (calculation(records, base, book, stale) || move) parts.set(main, bytes);
		}
		for (const [index, edit] of tabs) {
			const chart = source.chartSheets?.get(index);
			const part = chart ?? source.worksheets.get(index);
			if (!part) refuseSettings();
			const bytes = await copy(part);
			patchTab(bytes, part, max, !!chart, edit);
			parts.set(part, bytes);
		}
	}
	return { changed, comparable, layout, apply };
}
