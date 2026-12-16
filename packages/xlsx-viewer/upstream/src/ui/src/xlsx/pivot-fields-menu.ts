import {
	pivotSubtotalFields,
	type PivotArea,
	type PivotAreaItem,
	type PivotTable,
} from 'ooxml-core/xlsx';
import type { MenuEntry } from 'ooxml-core/xlsx/ui';

export interface PivotItemActions {
	move(item: PivotAreaItem, to: PivotArea, at?: number): void;
	remove(item: PivotAreaItem): void;
	settings(item: PivotAreaItem): void;
	/** Entries of the item's area (the Values entry of Rows or Columns counts as one). */
	count(area: PivotArea): number;
}

const AREA_MOVES: readonly (readonly [PivotArea, string])[] = [
	['filters', 'Move to Report Filter'],
	['rows', 'Move to Row Labels'],
	['columns', 'Move to Column Labels'],
	['values', 'Move to Values'],
];

/**
 * The menu of one field or area entry (Excel's drop-down on each entry): the same moves the
 * keyboard and drag and drop make, plus Remove Field and the field's settings.
 */
export function pivotItemMenu(
	pivot: PivotTable,
	item: PivotAreaItem,
	actions: PivotItemActions,
	disabled: boolean,
): MenuEntry[] {
	const last = actions.count(item.area) - 1;
	const entry = (id: string, label: string, action: () => void, off = false): MenuEntry => ({
		id,
		label,
		action,
		disabled: disabled || off,
	});
	const entries: MenuEntry[] = [
		entry('up', 'Move Up', () => actions.move(item, item.area, item.index - 1), item.index <= 0),
		entry(
			'down',
			'Move Down',
			() => actions.move(item, item.area, item.index + 1),
			item.index >= last,
		),
		entry('start', 'Move to Beginning', () => actions.move(item, item.area, 0), item.index <= 0),
		entry('end', 'Move to End', () => actions.move(item, item.area, last + 1), item.index >= last),
	];
	const targets = AREA_MOVES.filter(
		([area]) =>
			area !== item.area &&
			(item.kind !== 'axis-values' || area === 'rows' || area === 'columns') &&
			(item.kind !== 'calculated' || false),
	);
	targets.forEach(([area, label], i) => {
		const move = entry(`to-${area}`, label, () => actions.move(item, area));
		entries.push(i === 0 ? { ...move, separatorBefore: true } : move);
	});
	if (item.kind === 'field' || item.kind === 'measure') {
		entries.push({
			...entry('remove', 'Remove Field', () => actions.remove(item)),
			separatorBefore: true,
		});
		const inSettings = item.kind === 'measure' || pivotSubtotalFields(pivot).includes(item.field);
		entries.push(
			entry(
				'settings',
				item.kind === 'measure' ? 'Value Field Settings...' : 'Field Settings...',
				() => actions.settings(item),
				!inSettings,
			),
		);
	}
	return entries;
}
