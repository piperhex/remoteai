import { VbaHostError } from './host-objects';
import { checkRange, type Span, type WordStory, type WordStoryPort } from './word-story';

interface TableCell extends Span {
	readonly columnSpan?: number;
	readonly rowSpan?: number;
	/** One empty CR BEL for every cell covered by a vertical merge. */
	readonly continuation?: boolean;
}

/** Absolute main-story offsets. Each cell includes its trailing CR + BEL.
 * Each row has another CR + BEL after its last cell.
 * Omit rows for a complex table so later tables keep their original indexes. */
export interface WordTable extends Span {
	readonly name?: string;
	readonly rows?: readonly (readonly TableCell[])[];
}

export function intersects(a: Span, b: Span) {
	return a.start < b.end && (a.end > b.start || a.start === b.start);
}

function validate(table: WordTable, text: string) {
	const rows = table.rows;
	if (!rows?.length) throw new VbaHostError(4605, 'The table grid is unavailable.');
	let width = 0,
		gridWidth = 0;
	let variableColumns = false,
		vertical = false;
	let offset = table.start;
	const visible: { row: number; col: number }[] = [];
	const index = new Map<number, number>();
	const columns: number[][] = [];
	const continuations = new Map<number, number>();
	// Vertical continuations have a real marker but are not addressable cells.
	// Match the covering range to the original cell in grid coordinates.
	const covered = new Map<number, { endRow: number; span: number }>();
	for (const [r, row] of rows.entries()) {
		if (!row.length) throw new VbaHostError(4605);
		let gridCol = 0;
		width = Math.max(width, row.length);
		for (const [col, cell] of row.entries()) {
			const span = cell.columnSpan ?? 1;
			const height = cell.rowSpan ?? 1;
			if (
				!Number.isSafeInteger(span) ||
				span < 1 ||
				!Number.isSafeInteger(height) ||
				height < 1 ||
				r + height > rows.length
			)
				throw new VbaHostError(4605);
			if ((gridCol + span) * rows.length > 65_536) throw new VbaHostError(7);
			if (span !== (rows[0]![col]?.columnSpan ?? 1)) variableColumns = true;
			checkRange(cell, table.end);
			if (
				cell.start !== offset ||
				cell.end - offset < 2 ||
				!text.endsWith('\r\u0007', cell.end) ||
				text.indexOf('\u0007', offset) !== cell.end - 1
			)
				throw new VbaHostError(4605);
			const prior = covered.get(gridCol);
			if (cell.continuation) {
				if (
					!prior ||
					prior.endRow <= r ||
					prior.span !== span ||
					height !== 1 ||
					cell.end !== offset + 2
				)
					throw new VbaHostError(4605);
				continuations.set(cell.start, r - prior.endRow);
			} else {
				for (let i = gridCol; i < gridCol + span; i++)
					if ((covered.get(i)?.endRow ?? 0) > r) throw new VbaHostError(4605);
				if (height > 1) {
					covered.set(gridCol, { endRow: r + height, span });
					vertical = true;
				}
				index.set(cell.start, visible.length);
				visible.push({ row: r, col });
				(columns[col] ??= []).push(r);
			}
			gridCol += span;
			offset = cell.end;
		}
		if (!r) gridWidth = gridCol;
		if (gridWidth !== gridCol || !text.startsWith('\r\u0007', offset)) throw new VbaHostError(4605);
		offset += 2;
	}
	if (offset !== table.end) throw new VbaHostError(4605);
	return { rows, width, variableColumns, vertical, visible, index, columns, continuations };
}

/** Both APIs resolve cell coordinates again after a macro edit. Revision
 * checks prevent an old handle from addressing a different editor document. */
export function storyTables(input: WordStoryPort, story: WordStory) {
	let version: object | string | undefined;
	let layout = story.tableVersion;
	let entries: {
		index: number;
		name: string;
		table: WordTable;
		grid?: ReturnType<typeof validate>;
	}[] = [];
	const list = () => {
		const text = input.text();
		const current = input.revision?.() ?? text;
		// Splitting a vertical merge can leave every character and marker intact.
		if (version !== current || layout !== story.tableVersion) {
			const tables = input.tables?.() ?? [];
			if (tables.length > 4096) throw new VbaHostError(7);
			let offset = 0;
			entries = tables.map((table, index) => {
				checkRange(table, text.length);
				if (table.start < offset) throw new VbaHostError(4605);
				offset = table.end;
				return { index, name: table.name ?? 'Table' + (index + 1), table };
			});
			version = current;
			layout = story.tableVersion;
		}
		return entries;
	};
	const open = ({ index, name }: { index: number; name: string }) => {
		const guard = story.track(0, 0);
		const get = () => {
			guard.read();
			const entry = list()[index];
			if (!entry || entry.name !== name) throw new VbaHostError(5825);
			return entry;
		};
		const grid = () => {
			const entry = get();
			return (entry.grid ??= validate(entry.table, input.text()));
		};
		const cell = (row: number, column: number, error = 5941) => {
			const span = grid().rows[row]?.[column];
			if (!span || span.continuation) throw new VbaHostError(error);
			return span;
		};
		return {
			name,
			grid,
			cell,
			read: () => {
				grid();
				return get().table;
			},
		};
	};
	return { list, open };
}

export type StoryTable = ReturnType<ReturnType<typeof storyTables>['open']>;
