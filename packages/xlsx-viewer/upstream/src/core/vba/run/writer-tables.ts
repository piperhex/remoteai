import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeLong, officeText } from './office';
import {
	unoIndexAccess,
	unoIndexMembers,
	unoNameMembers,
	unoNames,
	unoRead,
	unoServices,
	unoServiceMembers,
	unoString,
} from './uno-members';
import type { VbaWireObject, VbaWireValue } from './wire';
import type { Span, WordStory, WordStoryPort } from './word-story';
import { storyTables } from './word-table-model';
import { address, cellPosition } from './writer-cell-address';
import { writerTableCursors } from './writer-table-cursor';

export const writerTableMembers = [unoRead('TextTables'), unoRead('getTextTables')];

export interface WriterCellMetadata {
	CellName: () => VbaWireValue;
	RowSpan: () => VbaWireValue;
}

export function writerTables(
	objects: VbaHostObjects,
	input: WordStoryPort,
	story: WordStory,
	makeCell: (read: () => Span, cell: WriterCellMetadata) => VbaWireObject,
) {
	const model = storyTables(input, story);
	const cursor = writerTableCursors(objects, story);
	objects.defineClass({
		name: 'WriterTables',
		members: [
			...unoIndexMembers,
			...unoNameMembers,
			unoRead('getByName', 'aName'),
			unoRead('hasByName', 'aName'),
		],
	});
	objects.defineClass({
		name: 'WriterTable',
		members: [
			...unoServiceMembers,
			...['Rows', 'Columns', 'Name', 'CellNames'].flatMap((name) => [
				unoRead(name),
				unoRead('get' + name),
			]),
			unoRead('getCellByName', 'aCellName'),
			unoRead('createCursorByCellName', 'aCellName'),
			unoRead('getCellByPosition', 'nColumn', 'nRow'),
		],
	});
	objects.defineClass({
		name: 'WriterTableAxis',
		members: [unoRead('Count'), unoRead('getCount'), unoRead('hasElements')],
	});

	const table = (entry: ReturnType<typeof model.list>[number]) => {
		const t = model.open(entry);
		const axis = (isRow: boolean) => () => {
			// Writer counts the physical cells in the first row, even if a later row is wider.
			const count = () => officeLong(isRow ? t.grid().rows.length : t.grid().rows[0]!.length);
			return objects.add('WriterTableAxis', {
				get: officeGetters({
					Count: count,
					getCount: count,
					hasElements: () => ({ t: 'boolean', v: true }),
				}),
			});
		};
		const rows = axis(true),
			columns = axis(false);
		const name = () => officeText(t.name);
		const cell = (row: number, col: number) => {
			const bounds = t.read();
			const guard = story.track(bounds.start, bounds.end);
			const slot = () => {
				guard.read();
				const entry = t.grid().rows[row]?.[col];
				if (!entry) throw new VbaHostError(9);
				return entry;
			};
			const read = () => {
				const span = slot();
				// Covered cells can have their own hidden text in Writer.
				// The editor only exposes their IDs. Never alias the merge origin.
				if (span.continuation) throw new VbaHostError(4605);
				return { start: span.start, end: span.end - 2 };
			};
			slot();
			return makeCell(read, {
				CellName: () => {
					slot();
					return officeText(address(row, col));
				},
				RowSpan: () => {
					const span = slot();
					return officeLong(t.grid().continuations.get(span.start) ?? span.rowSpan ?? 1);
				},
			});
		};
		const names = () => {
			const { visible } = t.grid();
			if (visible.length > 4096) throw new VbaHostError(7);
			return unoNames(() =>
				visible.map(({ row, col }) => ({ name: address(row, col) })),
			).getElementNames();
		};
		return objects.add('WriterTable', {
			get: officeGetters({
				...unoServices('com.sun.star.text.TextTable'),
				Name: name,
				getName: name,
				Rows: rows,
				getRows: rows,
				Columns: columns,
				getColumns: columns,
				CellNames: names,
				getCellNames: names,
				getCellByPosition: ([col, row]) => cell(officeIndex(row), officeIndex(col)),
				createCursorByCellName: ([arg]) => cursor(t, cellPosition(unoString(arg))),
				getCellByName: ([arg]) => {
					const { row, col } = cellPosition(unoString(arg));
					return t.grid().rows[row]?.[col] ? cell(row, col) : { t: 'object', id: null };
				},
			}),
		});
	};
	const named = (arg?: VbaWireValue) => {
		const name = unoString(arg);
		return model.list().find((item) => item.name === name);
	};
	const tables = () =>
		objects.add('WriterTables', {
			get: officeGetters({
				...unoIndexAccess(model.list, table),
				...unoNames(model.list),
				hasByName: ([arg]) => ({ t: 'boolean', v: !!named(arg) }),
				getByName: ([arg]) => {
					const entry = named(arg);
					if (!entry) throw new VbaHostError(9);
					return table(entry);
				},
			}),
		});
	return { TextTables: tables, getTextTables: tables };
}
