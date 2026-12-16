import { VbaHostError, type VbaHostObjects } from './host-objects';
import { officeIndex } from './office';
import type { VbaWireObject, VbaWireValue } from './wire';
import type { Span, WordStory } from './word-story';
import type { StoryTable } from './word-table-model';

export const cellEditMembers = [
	{ name: 'Merge', call: true, params: ['MergeTo'], required: 1 },
	{ name: 'Split', call: true, params: ['NumRows', 'NumColumns'] },
];

const dimension = (value?: VbaWireValue) =>
	!value || value.t === 'missing' ? 1 : officeIndex(value);

export function wordCellEdits(objects: VbaHostObjects, story: WordStory) {
	type Position = { table: StoryTable; read: () => Span };
	const handles = new WeakMap<object, Position>();
	function target(value?: VbaWireValue) {
		const key = value?.t === 'object' && value.id && objects.objectKey(value.id);
		const cell = key && handles.get(key);
		if (!cell) throw new VbaHostError(13);
		return cell;
	}
	return (table: StoryTable, row: number, column: number) => {
		const track = () => {
			const span = table.cell(row, column);
			return story.track(span.start, span.end);
		};
		let guard = track();
		const read = (): Span => {
			guard.read();
			return table.cell(row, column);
		};
		const call = (member: string, [first, second]: readonly VbaWireValue[]) => {
			const source = read().start;
			const bounds = table.read();
			if (member === 'Select') story.select(read());
			else if (member === 'Merge') {
				const other = target(first);
				const destination = other.read().start;
				if (other.table.read() !== bounds || source === destination) throw new VbaHostError(4605);
				story.editTable(bounds, { kind: 'merge', source, destination });
				// A reverse merge consumes this handle. Never let it retarget another cell.
				if (source < destination) guard = track();
			} else if (member === 'Split') {
				const rows = dimension(first),
					columns = dimension(second);
				if (rows < 1 || columns < 1 || rows > 63 || columns > 63 || rows * columns > 1024)
					throw new VbaHostError(4608);
				if (rows > 1 || columns > 1) {
					story.editTable(bounds, { kind: 'split', source, rows, columns });
					guard = track();
				}
			} else throw new VbaHostError(438);
			return undefined;
		};
		const bind = (handle: VbaWireObject) => {
			handles.set(objects.objectKey(handle.id!)!, { table, read });
			return handle;
		};
		return { call, read, bind };
	};
}
