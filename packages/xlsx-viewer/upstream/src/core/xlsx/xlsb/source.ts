import { sharedWeakMap } from '../../opc/shared-state';
import { defaultViewWorkbook } from '../named-views';
import { withWorkbookBindings } from '../document-modules';
import type { Workbook } from '../model';
import type { XlsxLoadLimits } from '../read/limits';
import type { VbaProjectModel } from '../../vba/project';
import type { SourceIndex } from '../read/source-index';
import type { XlsbBook } from './workbook';

interface BinaryPackage {
	original: Uint8Array;
	limits: Required<XlsxLoadLimits>;
	main: string;
	strings?: string;
	worksheets: ReadonlyMap<number, string>;
	/** Original drawing paths for sheets with unambiguous drawing records. */
	actions?: ReadonlyMap<number, { drawing?: string; vml?: string }>;
	formulaSheets: ReturnType<typeof formulaSheetIndexes>;
	chartSheets?: ReadonlyMap<number, string>;
	/** Original tab position to projected sheet index. Some macro and dialog sheets are opaque. */
	tabPositions?: ReadonlyMap<number, number>;
	/** Original BrtXF positions, before conversion deduplicates display styles. */
	xfMap: readonly number[];
	fonts: readonly import('../model').Font[];
	styles?: string;
	/** Absent on a sheet without an index, null if ownership cannot be established. */
	indexes: ReadonlyMap<string, string | null>;
}

/** BrtExternSheet refers to original tabs, unlike projected worksheet indexes.
 * A range may not cross a skipped macro sheet, chart or unresolved tab. */
export function formulaSheetIndexes(
	book: XlsbBook,
	positions: ReadonlyMap<number, number>,
	worksheets: ReadonlyMap<number, string>,
) {
	const indexes = new Map<string, number>();
	const tabs = new Map<string, number>();
	const names = book.sheets.map(({ name }) => (name.length <= 31 ? name.toLowerCase() : ''));
	const seen = new Set<string>();
	const duplicate = new Set<string>();
	for (const name of names) {
		if (seen.has(name)) duplicate.add(name);
		seen.add(name);
	}
	const skipped = [0];
	for (const [position, name] of names.entries()) {
		const tab = positions.get(position);
		const valid =
			name &&
			!duplicate.has(name) &&
			!/[:[\]]/u.test(name) &&
			tab !== undefined &&
			worksheets.has(tab);
		skipped.push(skipped[position]! + (valid ? 0 : 1));
		if (valid) tabs.set(name, position);
	}
	for (const [slot, { link, first, last }] of book.xti.entries()) {
		if (slot >= 0xffff) break;
		if (
			book.links[link] !== 'self' ||
			first < 0 ||
			last < first ||
			last >= names.length ||
			skipped[first] !== skipped[last + 1]
		)
			continue;
		const key = first === last ? names[first]! : `${names[first]}:${names[last]}`;
		if (!indexes.has(key)) indexes.set(key, slot);
	}
	return { indexes, tabs, skipped, count: book.xti.length };
}

export function worksheetIndexes(source: SourceIndex, sheets: Iterable<string>) {
	const indexes = new Map<string, string | null>();
	const owners = new Map<string, string>();
	for (const sheet of sheets) {
		for (const rel of source.rels(sheet).values()) {
			if (!rel.type.endsWith('/xlBinaryIndex')) continue;
			const part = source.target(sheet, rel);
			const owner = part && owners.get(part);
			if (owner) indexes.set(owner, null);
			if (part) owners.set(part, sheet);
			if (
				!part ||
				owner ||
				indexes.has(sheet) ||
				source.contentType(part)?.toLowerCase() !== 'application/vnd.ms-excel.binindexws'
			) {
				indexes.set(sheet, null);
			} else indexes.set(sheet, part);
		}
	}
	return indexes;
}

// The public source graph is the conversion to SpreadsheetML. Keep the input for a
// binary copy separate so raw BIFF parts can never leak into that graph or a shared edit.
const packages = sharedWeakMap<Workbook, BinaryPackage>('xlsx.biff12Source.v1');

export function rememberBinaryPackage(book: Workbook, source: BinaryPackage): void {
	packages.set(book, source);
}

export async function saveXlsb(book: Workbook, project?: VbaProjectModel): Promise<Uint8Array> {
	const source = packages.get(book);
	if (!source || book.format !== 'xlsb') throw new Error('The original .xlsb file is unavailable.');
	return withWorkbookBindings(
		book,
		async () => {
			const { writeBinaryPackage } = await import('./write');
			return writeBinaryPackage(defaultViewWorkbook(book), source, project);
		},
		project,
	);
}

export type { BinaryPackage };
