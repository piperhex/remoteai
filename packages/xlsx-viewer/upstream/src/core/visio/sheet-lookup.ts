import { executableCellFormula } from './cell-formula';
import type { VisioGeometryEdit } from './edit-commands';
import { VisioPackageError } from './package-common';
import { parseVsdxWithSheets } from './parser';
import { rowReferenceNames } from './row-reference-names';
import type { Cell, Cells, Sheet } from './sheet';
import { number } from './sheet';

export interface VisioSheetCell {
	readonly name: string;
	readonly local: boolean;
	readonly formula?: string;
	readonly result?: number;
	readonly calculated?: boolean;
	readonly value?: string;
}

function literal(cell: Cell): string | undefined {
	if (cell.formula === 'Inh' || cell.value === undefined || cell.error) return;
	if (cell.unit === 'STR') return `"${cell.value.replaceAll('"', '""')}"`;
	return cell.value;
}

/** Build the lookup only for a requested page. Don't retain XML or raw scene graphs in
 * the viewer. Inherited/style values use the same resolution as the geometry reader. */
export async function readVisioPageCells(input: Uint8Array | ArrayBuffer, pageId: string) {
	const sheets = new Map<string | undefined, Map<string, VisioSheetCell | null>>();
	let budget = 250_000;
	function collect(id: string | undefined, effective: Sheet, own: Sheet | undefined) {
		const entries = new Map<string, VisioSheetCell | null>();
		sheets.set(id, entries);
		function add(cells: Cells, local: Cells | undefined, names: (key: string) => string[]) {
			for (const [key, cell] of cells) {
				if (--budget < 0)
					throw new VisioPackageError('LIMIT_FORMULA_CELLS', 'Too many ShapeSheet cells.');
				const source = local?.get(key);
				const aliases = names(key);
				const name = aliases[0];
				if (!name) continue;
				const formula = executableCellFormula(cell.formula) ?? literal(cell);
				const result = cell.error || cell.unit === 'STR' ? NaN : number(cells, key, NaN);
				const entry: VisioSheetCell = {
					name,
					local: !!source && source.formula !== 'Inh',
					...(executableCellFormula(cell.formula) && { calculated: true }),
					...(formula !== undefined && { formula }),
					...(cell.value !== undefined && !cell.error && { value: cell.value }),
					...(Number.isFinite(result) && { result }),
				};
				for (const alias of aliases) {
					const lower = alias.toLowerCase();
					entries.set(lower, entries.has(lower) ? null : entry);
				}
			}
		}
		add(effective.cells, own?.cells, (key) => [key]);
		for (const [key, section] of effective.sections) {
			if (section.deleted) continue;
			const local = own?.sections.get(key);
			const prefix =
				section.name === 'Geometry' ? `Geometry${Number(section.index) + 1}` : section.name;
			add(section.cells, local?.cells, (name) => [`${prefix}.${name}`]);
			for (const [index, row] of section.rows) {
				if (row.deleted) continue;
				const ix = row.index === row.name ? undefined : row.index;
				add(row.cells, local?.rows.get(index)?.cells, (name) =>
					rowReferenceNames(section.name, section.index, ix, row.name, name),
				);
			}
		}
	}
	await parseVsdxWithSheets(input, { pages: [pageId] }, collect);
	return (shapeId: string | undefined, name: string) => {
		const entries = sheets.get(shapeId);
		if (!entries) throw new VisioPackageError('INVALID_SHAPE_ID', 'Sheet is no longer available.');
		const entry = entries.get(name.toLowerCase());
		if (entry === null) throw new VisioPackageError('EDIT_AMBIGUOUS_CELL', 'Ambiguous cell.');
		return entry;
	};
}

/** Cell.ResultIU uses inches and radians. Only translate literal local transform cells
 * into drawing commands. Never turn a cached formula result into a new literal. */
export async function visioResultEdit(
	pageId: string,
	shapeId: string,
	read: (name: string) => Promise<VisioSheetCell | undefined>,
	name: string,
	value: number,
): Promise<VisioGeometryEdit | undefined> {
	const target = { pageId, shapeId };
	const refuse = (): never => {
		throw new VisioPackageError('EDIT_PROTECTED_CELL', 'Unsupported ShapeSheet result assignment.');
	};
	if (!Number.isFinite(value) || !['PinX', 'PinY', 'Width', 'Height', 'Angle'].includes(name))
		return refuse();
	const cell = await read(name);
	if (!cell?.local || cell.calculated || cell.result === undefined) return refuse();
	if (cell.result === value) return;
	if (name === 'Angle') return { ...target, type: 'rotate-shape', angle: value };
	async function axis(key: string) {
		if (name === key) return value;
		const other = await read(key);
		return other?.local ? (other.result ?? refuse()) : refuse();
	}
	if (name === 'PinX' || name === 'PinY')
		return { ...target, type: 'move-shape', x: await axis('PinX'), y: await axis('PinY') };
	return {
		...target,
		type: 'resize-shape',
		width: await axis('Width'),
		height: await axis('Height'),
	};
}
