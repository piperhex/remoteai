// Shifts the references inside worksheet XML the model keeps verbatim (`Worksheet.preserved`):
// manual page breaks and the Excel 2010 extension list (sparklines, x14 conditional formats and
// data validations), the edit ranges ("Allow Edit Ranges"), cell watches and smart tags, so inserting
// or deleting rows and columns keeps them on the cells they belong to.
import type { CellRange } from '../address';
import { formatRange, parseRange } from '../address';
import type { Worksheet } from '../model';
import { parseSqref } from '../read/sheet-props';
import { buildXml, elements, parseXml, type XmlElement } from '../../xml/index';
import { type AxisShift, sameRange, shiftIndex } from './range-math';
import { joinRuleAreas, ruleAreas } from './band-rule-ranges';
import type { Band } from './shift-sheet';

const XM = 'http://schemas.microsoft.com/office/excel/2006/main';

/** Reports page breaks and extension ranges that an insertion would push beyond the grid. */
export function hasPreservedOverflow(
	sheet: Worksheet,
	shift: AxisShift,
	clipped: (range: CellRange) => boolean,
	banded: boolean,
): boolean {
	const keys = banded ? ['extLst'] : [shift.axis === 'row' ? 'rowBreaks' : 'colBreaks', 'extLst'];
	for (const key of keys)
		for (const xml of sheet.preserved.get(key) ?? []) {
			if (!xml.includes(key === 'extLst' ? 'sqref' : 'brk')) continue;
			let root: XmlElement;
			try {
				root = parseXml(xml).documentElement;
			} catch {
				// Malformed, unhandled markup remains verbatim, as it does in the shift writer.
				continue;
			}
			if (key === 'extLst') {
				if (
					descendants(root, XM, 'sqref').some((node) =>
						parseSqref(node.textContent ?? '').some(clipped),
					)
				)
					return true;
			} else if (
				elements(root).some(
					(node) =>
						node.localName === 'brk' &&
						shiftIndex(Number(node.getAttribute('id') ?? '0'), shift) === undefined,
				)
			)
				return true;
		}
	return false;
}

/** Rewrites one formula; `formulaSheet` is the sheet unqualified references point at. */
type Rewrite = (formula: string, formulaSheet: string) => string;

function descendants(root: XmlElement, ns: string, local: string): XmlElement[] {
	return Array.from(root.getElementsByTagNameNS(ns, local));
}

/** What an edit did to one preserved element. */
type Outcome = 'same' | 'changed' | 'drop';

/** Rewrites each preserved entry of `key` through `edit`; unchanged entries keep their text. */
function editEntries(
	sheet: Worksheet,
	key: string,
	edit: (root: XmlElement) => Outcome,
	quick: (xml: string) => boolean,
): void {
	const list = sheet.preserved.get(key);
	if (!list) return;
	const next: string[] = [];
	for (const xml of list) {
		if (!quick(xml)) {
			next.push(xml);
			continue;
		}
		let doc;
		try {
			doc = parseXml(xml);
		} catch {
			next.push(xml);
			continue;
		}
		const outcome = edit(doc.documentElement);
		if (outcome === 'same') next.push(xml);
		else if (outcome === 'changed') next.push(buildXml(doc));
	}
	if (next.length) sheet.preserved.set(key, next);
	else sheet.preserved.delete(key);
}

/** Moves manual page breaks: a break sits before row (column) `id` and moves with it. */
function shiftBreaks(root: XmlElement, shift: AxisShift): Outcome {
	let changed = false;
	for (const brk of elements(root).filter((e) => e.localName === 'brk')) {
		const id = Number(brk.getAttribute('id') ?? '0');
		const moved = shiftIndex(id, shift);
		if (moved === id) continue;
		changed = true;
		// Deleting the row (column) a break sits before removes the break, as in Excel.
		if (moved === undefined || moved === 0) root.removeChild(brk);
		else brk.setAttribute('id', String(moved));
	}
	if (!changed) return 'same';
	const left = elements(root).filter((e) => e.localName === 'brk');
	if (!left.length) return 'drop';
	if (root.hasAttribute('count')) root.setAttribute('count', String(left.length));
	if (root.hasAttribute('manualBreakCount')) {
		const manual = left.filter((b) => /^(1|true)$/.test(b.getAttribute('man') ?? '')).length;
		root.setAttribute('manualBreakCount', String(manual));
	}
	return 'changed';
}

/** Removes `node` and every ancestor (below `root`) the removal leaves without elements. */
function removeUpwards(node: XmlElement, root: XmlElement): void {
	let current: XmlElement | null = node;
	while (current && current !== root) {
		const parent: XmlElement | null = current.parentNode as XmlElement | null;
		parent?.removeChild(current);
		if (!parent) break;
		// A sparkline group without sparklines still holds its colours; it goes too.
		const emptied =
			elements(parent).length === 0 ||
			(parent.localName === 'sparklineGroup' &&
				!elements(parent).some((e) => e.localName === 'sparklines'));
		if (!emptied) break;
		current = parent;
	}
}

/**
 * Shifts every `xm:sqref` in an extension list. A sparkline, conditional format or validation
 * whose cells were all deleted is removed, with any container it leaves empty.
 */
function shiftSqrefs(
	root: XmlElement,
	moveRanges: (range: CellRange) => CellRange[],
	shift: AxisShift,
	band?: Band,
): Outcome {
	let changed = false;
	for (const sqref of descendants(root, XM, 'sqref')) {
		const old = sqref.textContent ?? '';
		const owner = sqref.parentNode as XmlElement | null;
		const parsed = parseSqref(old);
		const validation = owner?.localName === 'dataValidation';
		const ranges =
			band && parsed.length > 1 && (validation || owner?.localName === 'conditionalFormatting')
				? joinRuleAreas(ruleAreas(parsed, shift, band), shift, validation)
				: parsed.flatMap(moveRanges);
		const text = ranges.map(formatRange).join(' ');
		if (text === old.trim()) continue;
		changed = true;
		if (ranges.length) sqref.textContent = text;
		else if (owner) removeUpwards(owner, root);
	}
	if (!changed) return 'same';
	for (const list of elements(root).flatMap((ext) => elements(ext)))
		if (list.localName === 'dataValidations' && list.hasAttribute('count'))
			list.setAttribute('count', String(elements(list).length));
	return elements(root).length > 0 ? 'changed' : 'drop';
}

/**
 * The preserved worksheet elements whose attribute holds cell references, as [kept element, the
 * element carrying the attribute, the attribute]. `protectedRange@sqref` is
 * Excel's "Allow Edit Ranges" (a password-free edit range), `cellWatch@r` a Watch Window cell and
 * `cellSmartTags@r` a cell with smart tags. `dataConsolidate` is not here: Excel keeps its `dataRef` sources as written
 * (measured, `__fixtures__/excel-structural-shifts.json`).
 */
const REFERENCE_ATTRIBUTES: readonly (readonly [string, string, string])[] = [
	['protectedRanges', 'protectedRange', 'sqref'],
	['cellWatches', 'cellWatch', 'r'],
	['smartTags', 'cellSmartTags', 'r'],
];

/** The elements named `local` below `root`, whatever their namespace prefix. */
function namedBelow(root: XmlElement, local: string): XmlElement[] {
	const found: XmlElement[] = [];
	for (const child of elements(root)) {
		if (child.localName === local) found.push(child);
		else found.push(...namedBelow(child, local));
	}
	return found;
}

/**
 * Shifts the references an attribute holds (a space separated list, as `sqref`, or one cell). A
 * reference the shift leaves where it is keeps its text, so whole-column and whole-row references
 * are not rewritten, and a token that does not parse is kept as written (the shift cannot tell what
 * it covers). An element whose references were all deleted is removed, with any container it leaves
 * empty.
 */
function shiftReferenceAttributes(
	root: XmlElement,
	local: string,
	attribute: string,
	moveReferences: (range: CellRange) => CellRange[],
): Outcome {
	let changed = false;
	for (const node of namedBelow(root, local)) {
		const tokens = (node.getAttribute(attribute) ?? '').split(/\s+/).filter(Boolean);
		const next: string[] = [];
		let moved = false;
		for (const token of tokens) {
			const range = parseRange(token);
			if (!range) {
				next.push(token);
				continue;
			}
			const pieces = moveReferences(range);
			if (pieces.length === 1 && sameRange(pieces[0]!, range)) next.push(token);
			else {
				for (const piece of pieces) next.push(formatRange(piece));
				moved = true;
			}
		}
		if (!moved) continue;
		changed = true;
		if (next.length) node.setAttribute(attribute, next.join(' '));
		else removeUpwards(node, root);
	}
	if (!changed) return 'same';
	return elements(root).length > 0 ? 'changed' : 'drop';
}

/**
 * Moves the references in a sheet's preserved XML for a row or column insert/delete. With a band
 * (insert/delete cells) page breaks stay put, as in Excel.
 */
export function shiftPreservedXml(
	sheet: Worksheet,
	shift: AxisShift,
	moveRange: (range: CellRange) => CellRange | undefined,
	banded: boolean | Band,
	moveRanges: (range: CellRange) => CellRange[] = (range) => {
		const moved = moveRange(range);
		return moved ? [moved] : [];
	},
	moveReferences: (range: CellRange) => CellRange[] = moveRanges,
): void {
	if (!banded)
		editEntries(
			sheet,
			shift.axis === 'row' ? 'rowBreaks' : 'colBreaks',
			(root) => shiftBreaks(root, shift),
			(xml) => xml.includes('brk'),
		);
	editEntries(
		sheet,
		'extLst',
		(root) => shiftSqrefs(root, moveRanges, shift, typeof banded === 'object' ? banded : undefined),
		(xml) => xml.includes('sqref'),
	);
	for (const [key, element, attribute] of REFERENCE_ATTRIBUTES)
		editEntries(
			sheet,
			key,
			(root) => shiftReferenceAttributes(root, element, attribute, moveReferences),
			(xml) => xml.includes(element),
		);
}

/**
 * Rewrites the formulas (`xm:f`) of a sheet's preserved extension list: sparkline sources and x14
 * conditional-format and validation formulas.
 */
export function rewritePreservedFormulas(sheet: Worksheet, rewrite: Rewrite): void {
	editEntries(
		sheet,
		'extLst',
		(root) => {
			let changed = false;
			for (const f of descendants(root, XM, 'f')) {
				const text = f.textContent ?? '';
				let next = text;
				try {
					next = rewrite(text, sheet.name);
				} catch {
					next = text;
				}
				if (next === text) continue;
				f.textContent = next;
				changed = true;
			}
			return changed ? 'changed' : 'same';
		},
		(xml) => xml.includes(':f>'),
	);
}
