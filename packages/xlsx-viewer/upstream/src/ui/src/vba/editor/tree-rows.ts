/**
 * The Project Explorer's rows as data: which rows show (children of closed rows left out), their
 * level and place among their siblings, and which of them to draw for a scroll position. Linear in
 * the number of rows. DOM-free.
 *
 * @module vba/editor/tree-rows
 */
import type { VbaEditorModule, VbaEditorProject } from '../types';

export const ROOT = 'project';

export interface Row {
	id: string;
	parent: string | null;
	expandable: boolean;
	module?: VbaEditorModule;
}

export interface PlacedRow {
	row: Row;
	level: number;
	size: number;
	position: number;
}

/** The rows a keyboard walk visits, in order. */
export function treeRows(project: VbaEditorProject | null, collapsed: ReadonlySet<string>): Row[] {
	if (!project) return [];
	const rows: Row[] = [{ id: ROOT, parent: null, expandable: !project.locked }];
	if (project.locked || collapsed.has(ROOT)) return rows;
	const byKind = new Map<string, VbaEditorModule[]>();
	for (const module of project.modules) {
		const list = byKind.get(module.kind);
		if (list) list.push(module);
		else byKind.set(module.kind, [module]);
	}
	for (const group of project.groups) {
		const modules = byKind.get(group.kind);
		if (!modules?.length) continue;
		const id = `group-${group.kind}`;
		rows.push({ id, parent: ROOT, expandable: true });
		if (collapsed.has(id)) continue;
		for (const module of modules)
			rows.push({ id: `module-${module.id}`, parent: id, expandable: false, module });
	}
	return rows;
}

/** Each row with its level and place among its siblings (the tree is flat in the DOM). */
export function placeRows(rows: readonly Row[]): PlacedRow[] {
	const sizes = new Map<string | null, number>();
	for (const row of rows) sizes.set(row.parent, (sizes.get(row.parent) ?? 0) + 1);
	const seen = new Map<string | null, number>();
	return rows.map((row) => {
		const position = (seen.get(row.parent) ?? 0) + 1;
		seen.set(row.parent, position);
		const level = row.parent === null ? 1 : row.module ? 3 : 2;
		return { row, level, size: sizes.get(row.parent) ?? 1, position };
	});
}

/** Below this many rows every row is drawn. */
export const VIRTUAL_ROWS = 300;
/** Rows drawn beyond the visible ones on each side. */
const OVERSCAN = 30;

/** The rows to draw (`from` to `to`, exclusive) for a scroll position. */
export function treeWindow(
	scrollTop: number,
	height: number,
	rowHeight: number,
	count: number,
): { from: number; to: number } {
	if (count <= VIRTUAL_ROWS) return { from: 0, to: count };
	const size = rowHeight > 0 ? rowHeight : 24;
	const first = Math.floor(Math.max(0, scrollTop) / size);
	const visible = Math.ceil((height > 0 ? height : 600) / size);
	return {
		from: Math.max(0, first - OVERSCAN),
		to: Math.min(count, first + visible + OVERSCAN),
	};
}
