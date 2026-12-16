import { VbaHostError, type VbaHostObjects } from './host-objects';
import {
	officeCollectionClass,
	officeGetters,
	officeIndex,
	officeIndexedProperty,
	officeLong,
} from './office';
import type { VbaWireObject, VbaWireValue } from './wire';
import type { Span, WordStory, WordStoryPort } from './word-story';
import { cellEditMembers, wordCellEdits } from './word-cell-edit';
import { intersects, storyTables, type StoryTable } from './word-table-model';

export const tableConstants = {
	wdWithInTable: 12,
	wdAtEndOfRowMarker: 31,
	wdStartOfRangeRowNumber: 13,
	wdEndOfRangeRowNumber: 14,
	wdStartOfRangeColumnNumber: 16,
	wdEndOfRangeColumnNumber: 17,
};
export const tableMembers = [
	officeIndexedProperty('Cells'),
	officeIndexedProperty('Rows'),
	officeIndexedProperty('Columns'),
	{ name: 'Information', get: true, params: ['Type'], required: 1 },
];

export function wordTables(
	objects: VbaHostObjects,
	input: WordStoryPort,
	story: WordStory,
	range: (start: number, end: number) => VbaWireObject,
) {
	const model = storyTables(input, story);
	const edits = wordCellEdits(objects, story);
	const toRange = ({ start, end }: Span) => range(start, end);
	const spanMembers = [
		{ name: 'Range', get: true },
		{ name: 'Select', call: true, params: [] },
	];
	const select = (read: () => Span) => () => {
		story.select(read());
		return undefined;
	};
	for (const name of ['Tables', 'Rows', 'Columns', 'Cells'])
		officeCollectionClass(objects, name, [
			{ name: 'First', get: true },
			{ name: 'Last', get: true },
		]);
	objects.defineClass({
		name: 'Table',
		members: [
			...spanMembers,
			{ name: 'Uniform', get: true },
			officeIndexedProperty('Rows'),
			officeIndexedProperty('Columns'),
			{ name: 'Cell', get: true, params: ['Row', 'Column'], required: 2 },
		],
	});
	objects.defineClass({
		name: 'Cell',
		members: [
			...cellEditMembers,
			...spanMembers,
			...['RowIndex', 'ColumnIndex', 'Row', 'Column', 'Next', 'Previous'].map((name) => ({
				name,
				get: true,
			})),
		],
	});
	for (const name of ['Row', 'Column'])
		objects.defineClass({
			name,
			members: [
				...(name === 'Row' ? spanMembers : []),
				officeIndexedProperty('Cells'),
				{ name: 'Index', get: true },
			],
		});

	function collection(name: string, count: () => number, at: (i: number) => VbaWireObject) {
		const item = (i: number) => {
			if (i < 1 || i > count()) throw new VbaHostError(5941);
			return at(i - 1);
		};
		return ([index]: readonly VbaWireValue[]) => {
			if (index && index.t !== 'missing') return item(officeIndex(index));
			return objects.add(name, {
				get: officeGetters({
					Count: () => officeLong(count()),
					Item: ([i]) => item(officeIndex(i)),
					First: () => item(1),
					Last: () => item(count()),
				}),
				enumerate: () => {
					const n = count();
					if (n > 4096) throw new VbaHostError(7);
					return Array.from({ length: n }, (_, i) => at(i));
				},
			});
		};
	}

	function cell(t: StoryTable, row: number, col: number): VbaWireObject {
		const { read, call, bind } = edits(t, row, col);
		const adjacent = (step: number): VbaWireObject => {
			const { visible, index } = t.grid();
			const next = visible[index.get(read().start)! + step];
			return next ? cell(t, next.row, next.col) : { t: 'object', id: null };
		};
		const get = officeGetters({
			Range: () => toRange(read()),
			RowIndex: () => officeLong(row + 1),
			ColumnIndex: () => officeLong(col + 1),
			Row: () => axis(t, true, row),
			Column: () => axis(t, false, col),
			Next: () => adjacent(1),
			Previous: () => adjacent(-1),
		});
		return bind(
			objects.add('Cell', {
				get: (name, args) => {
					read();
					return get(name, args);
				},
				call,
			}),
		);
	}

	function axis(t: StoryTable, isRow: boolean, index: number): VbaWireObject {
		const bounds = t.read();
		const guard = story.track(bounds.start, bounds.end);
		const grid = t.grid();
		if (isRow && grid.vertical) throw new VbaHostError(5991);
		if (!isRow && grid.variableColumns) throw new VbaHostError(5992);
		const read = () => {
			guard.read();
			return {
				start: t.cell(index, 0).start,
				end: t.grid().rows[index]!.at(-1)!.end + 2,
			};
		};
		return objects.add(isRow ? 'Row' : 'Column', {
			get: officeGetters({
				Range: () => toRange(read()),
				Index: () => {
					guard.read();
					return officeLong(index + 1);
				},
				Cells: collection(
					'Cells',
					() => {
						guard.read();
						return isRow ? t.grid().rows[index]!.length : t.grid().columns[index]!.length;
					},
					(i) => (isRow ? cell(t, index, i) : cell(t, t.grid().columns[index]![i]!, index)),
				),
			}),
			...(isRow ? { call: select(read) } : {}),
		});
	}

	function table(t: StoryTable) {
		return objects.add('Table', {
			get: officeGetters({
				Range: () => toRange(t.read()),
				Uniform: () => ({ t: 'boolean', v: !t.grid().vertical && !t.grid().variableColumns }),
				Rows: collection(
					'Rows',
					() => t.grid().rows.length,
					(i) => axis(t, true, i),
				),
				Columns: collection(
					'Columns',
					() => t.grid().width,
					(i) => axis(t, false, i),
				),
				Cell: ([row, col]) => cell(t, officeIndex(row) - 1, officeIndex(col) - 1),
			}),
			call: select(t.read),
		});
	}

	const tables = (bounds?: () => Span) => {
		const current = () => {
			const selection = bounds?.();
			return selection
				? model.list().filter((item) => intersects(selection, item.table))
				: model.list();
		};
		return collection(
			'Tables',
			() => current().length,
			(i) => table(model.open(current()[i]!)),
		);
	};

	// Cache coordinates, never host handles. A selection change invalidates
	// this view even when the editor document has stayed the same.
	let prior: Span | undefined;
	let priorList: ReturnType<typeof model.list> | undefined;
	type Coordinate = { t: StoryTable; row: number; col: number };
	let coordinates: { cells: Coordinate[]; rows: Coordinate[]; columns: Coordinate[] } = {
		cells: [],
		rows: [],
		columns: [],
	};
	const coordinatesAt = (span: Span) => {
		const list = model.list();
		if (priorList === list && prior?.start === span.start && prior.end === span.end)
			return coordinates;
		const result: typeof coordinates = { cells: [], rows: [], columns: [] };
		let covered = 0;
		for (const entry of list) {
			if (!intersects(span, entry.table)) continue;
			const t = model.open(entry);
			const columns = new Set<number>();
			const priorCells = result.cells.length;
			for (const [row, cells] of t.grid().rows.entries()) {
				for (const [col, item] of cells.entries()) {
					if (item.continuation || !intersects(span, item)) continue;
					if (++covered > 65_536) throw new VbaHostError(7);
					const point = { t, row, col };
					if (!columns.has(col)) {
						columns.add(col);
						result.columns.push(point);
					}
					const last = result.rows.at(-1);
					if (last?.t !== t || last.row !== row) result.rows.push(point);
					result.cells.push(point);
				}
			}
			// Word exposes only the first covered cell if the range ends
			// in the paragraph following the table, e.g. Document.Content.
			if (span.end > entry.table.end && result.cells.length > priorCells)
				result.cells.length = priorCells + 1;
		}
		prior = span;
		priorList = list;
		coordinates = result;
		return coordinates;
	};
	function members(bounds: () => Span) {
		const current = () => coordinatesAt(bounds());
		const information = ([value]: readonly VbaWireValue[]): VbaWireValue => {
			const type = officeIndex(value);
			const span = bounds();
			const point = type === 14 || type === 17 ? Math.max(span.start, span.end - 1) : span.start;
			const entry = model.list().find(({ table }) => table.start <= point && point < table.end);
			if (type === tableConstants.wdWithInTable) return { t: 'boolean', v: !!entry };
			if (type === tableConstants.wdAtEndOfRowMarker) {
				const atMark =
					span.start === span.end &&
					entry &&
					model
						.open(entry)
						.grid()
						.rows.some((row) => row.at(-1)!.end === point);
				return { t: 'boolean', v: !!atMark };
			}
			if (![13, 14, 16, 17].includes(type)) throw new VbaHostError(445);
			if (!entry) return officeLong(-1);
			const { rows } = model.open(entry).grid();
			for (const [row, cells] of rows.entries()) {
				const col = cells.findIndex((item) => point < item.end);
				if (col >= 0) return officeLong((type <= 14 ? row : col) + 1);
				if (point < cells.at(-1)!.end + 2) return officeLong(type <= 14 ? row + 1 : cells.length);
			}
			throw new VbaHostError(4605);
		};
		return {
			Tables: tables(bounds),
			Information: information,
			Rows: collection(
				'Rows',
				() => current().rows.length,
				(i) => {
					const { t, row } = current().rows[i]!;
					return axis(t, true, row);
				},
			),
			Columns: collection(
				'Columns',
				() => current().columns.length,
				(i) => {
					const { t, col } = current().columns[i]!;
					return axis(t, false, col);
				},
			),
			Cells: collection(
				'Cells',
				() => current().cells.length,
				(i) => {
					const { t, row, col } = current().cells[i]!;
					return cell(t, row, col);
				},
			),
		};
	}
	return { tables: tables(), members };
}
