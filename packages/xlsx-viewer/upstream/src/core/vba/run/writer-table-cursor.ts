import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeGetters, officeIndex, officeText } from './office';
import { unoRead, unoCall, unoString } from './uno-members';
import type { VbaWireValue } from './wire';
import type { WordStory } from './word-story';
import type { StoryTable } from './word-table-model';
import { address, cellPosition } from './writer-cell-address';

type Point = ReturnType<typeof cellPosition>;
const bool = (value?: VbaWireValue) =>
	value?.t === 'boolean' ? value.v : officeIndex(value) !== 0;
const result = (v: boolean): VbaWireValue => ({ t: 'boolean', v });
const label = ({ row, col }: Point) => address(row, col);

export function writerTableCursors(objects: VbaHostObjects, story: WordStory) {
	objects.defineClass({
		name: 'WriterTableCursor',
		members: [
			unoRead('RangeName'),
			unoRead('getRangeName'),
			unoRead('gotoCellByName', 'aCellName', 'bExpand'),
			...['goLeft', 'goRight', 'goUp', 'goDown'].map((name) => unoRead(name, 'nCount', 'bExpand')),
			unoCall('gotoStart', 'bExpand'),
			unoCall('gotoEnd', 'bExpand'),
			unoRead('mergeRange'),
			unoRead('splitRange', 'nCount', 'bHorizontal'),
		],
	});

	return (table: StoryTable, initial: Point) => {
		const track = () => {
			const bounds = table.read();
			return story.track(bounds.start, bounds.end);
		};
		let guard = track();
		let anchor = initial,
			point = initial;
		const position = ({ row, col }: Point) => {
			guard.read();
			return table.cell(row, col, 9);
		};
		position(initial);
		const ends = () => {
			const before = position(anchor).start;
			const after = position(point).start;
			return before <= after ? ([anchor, point] as const) : ([point, anchor] as const);
		};
		const name = () => {
			const [a, b] = ends();
			return officeText(label(a) === label(b) ? label(a) : label(a) + ':' + label(b));
		};
		const move = (next: Point, expand: boolean) => {
			position(next);
			if (!expand) anchor = next;
			point = next;
		};
		const travel =
			(vertical: boolean, step: number) =>
			([arg, expand]: readonly VbaWireValue[]) => {
				const count = officeIndex(arg);
				if (count < 0 || count > 32767) throw new VbaHostError(5);
				const { visible, index, rows, variableColumns, vertical: merged } = table.grid();
				const current = position(point);
				if (vertical && (variableColumns || merged)) throw new VbaHostError(445);
				const from = vertical ? point.row : index.get(current.start)!;
				const to = from + step * count;
				const dest = Math.max(0, Math.min(to, (vertical ? rows.length : visible.length) - 1));
				move(vertical ? { ...point, row: dest } : visible[dest]!, bool(expand));
				return result(to === dest);
			};
		const reset = (cell: Point) => {
			guard = track();
			move(cell, false);
			return result(true);
		};
		return objects.add('WriterTableCursor', {
			get: officeGetters({
				RangeName: name,
				getRangeName: name,
				gotoCellByName: ([arg, expand]) => {
					const next = cellPosition(unoString(arg));
					const target = table.grid().rows[next.row]?.[next.col];
					if (!target || target.continuation) return result(false);
					move(next, bool(expand));
					return result(true);
				},
				goLeft: travel(false, -1),
				goRight: travel(false, 1),
				goUp: travel(true, -1),
				goDown: travel(true, 1),
				mergeRange: () => {
					const [first, last] = ends();
					if (label(first) === label(last)) return result(false);
					const a = { row: first.row, col: Math.min(first.col, last.col) };
					const b = { row: last.row, col: Math.max(first.col, last.col) };
					const grid = table.grid();
					if ((grid.variableColumns || grid.vertical) && first.col > last.col)
						throw new VbaHostError(445);
					story.editTable(table.read(), {
						kind: 'merge',
						source: position(a).start,
						destination: position(b).start,
					});
					return reset(a);
				},
				splitRange: ([arg, horizontal]) => {
					const [a, b] = ends();
					if (label(a) !== label(b)) throw new VbaHostError(445);
					const count = officeIndex(arg);
					if (count < 1 || count > 62) throw new VbaHostError(5);
					const stacked = bool(horizontal);
					// UNO nCount is additional cells. A horizontal cut adds a row.
					story.editTable(table.read(), {
						kind: 'split',
						source: position(a).start,
						rows: stacked ? count + 1 : 1,
						columns: stacked ? 1 : count + 1,
						keepParagraphsInFirstCell: true,
					});
					return reset(a);
				},
			}),
			call: (method, [expand]) => {
				const { visible } = table.grid();
				move(method === 'gotoStart' ? visible[0]! : visible.at(-1)!, bool(expand));
				return undefined;
			},
		});
	};
}
