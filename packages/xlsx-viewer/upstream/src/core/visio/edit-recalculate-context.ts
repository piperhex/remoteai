import type { VisioPackage } from './package';
import { related, visioXml } from './parts';
import { attribute, children } from './sheet';
import { readPageQualifier } from './formula-page-qualifier';
import type { VisioFormulaReference } from './formula';
import { fail } from './package-common';
import { editMaxCells } from './memory-budget';

/**
 * What a formula needs to read another page or the document: the page names `Pages[name]!` resolves
 * against, and the sheets (page and document) that sit outside the page contents being edited.
 */
export interface VisioRecalculationContext {
	/** Lower-case NameU of each page (what stored formulas use), mapped to its ID; `null` if shared. */
	pageNamesU: ReadonlyMap<string, string | null>;
	/** Lower-case Name of each page, tried when no NameU matches; `null` if shared. */
	pageNames: ReadonlyMap<string, string | null>;
	/** The PageSheet of each page, as stored in the pages part (read as inputs, never rewritten). */
	pageSheets: ReadonlyMap<string, Element>;
	/** The DocumentSheet of the drawing. */
	documentSheet?: Element;
	/** Where the pages and document parts live, so a recalculated sheet cell can be saved there. */
	sheetParts?: { pages?: SheetPart; document?: SheetPart };
	/** The sheet parts whose cells a recalculation rewrote; the transaction saves them. */
	dirtySheets: Set<'pages' | 'document'>;
	/** Bounds the work spent scanning formulas too long to parse. */
	longScan: LongFormulaScan;
	/** The cells one dependency index may hold, from the edit's memory budget (`editMaxCells`). */
	maxCells?: number;
}

export interface SheetPart {
	path: string;
	root: Element;
}

/** Total bytes of over-long formulas one transaction may scan, and what is already known of them. */
export interface LongFormulaScan {
	remaining: number;
	memo: Map<string, CrossPageReads | null>;
}

/** The pseudo page the document sheet is indexed under. */
export const DOCUMENT_PAGE = '\u0001document';

const contexts = new WeakMap<object, VisioRecalculationContext>();
/** Remember the context of one set of page roots (or of one cell index built from them). */
export const setVisioRecalculationContext = (
	target: object,
	context: VisioRecalculationContext,
): void => void contexts.set(target, context);
export const visioRecalculationContext = (target: object): VisioRecalculationContext | undefined =>
	contexts.get(target);

/** Page names come from the pages part, the document sheet from the document part. */
export function createVisioRecalculationContext(
	pages: Element,
	document?: Element,
	options: {
		pagesPath?: string;
		documentPath?: string;
		/** Budget for scanning formulas over `MAX_FORMULA` characters, in characters. */
		maxLongScanBytes?: number;
		/** The cells one dependency index may hold. */
		maxCells?: number;
	} = {},
): VisioRecalculationContext {
	const pageNamesU = new Map<string, string | null>();
	const pageNames = new Map<string, string | null>();
	const pageSheets = new Map<string, Element>();
	const add = (names: Map<string, string | null>, name: string | undefined, id: string) => {
		if (name === undefined) return;
		const value = name.toLowerCase();
		const known = names.get(value);
		names.set(value, known === undefined || known === id ? id : null);
	};
	for (const page of children(pages, 'Page')) {
		const id = attribute(page, 'ID');
		if (!id) continue;
		add(pageNamesU, attribute(page, 'NameU'), id);
		add(pageNames, attribute(page, 'Name'), id);
		const sheet = children(page, 'PageSheet')[0];
		if (sheet) pageSheets.set(id, sheet);
	}
	const documentSheet = document ? children(document, 'DocumentSheet')[0] : undefined;
	const sheetParts: NonNullable<VisioRecalculationContext['sheetParts']> = {};
	if (options.pagesPath) sheetParts.pages = { path: options.pagesPath, root: pages };
	if (document && options.documentPath)
		sheetParts.document = { path: options.documentPath, root: document };
	return {
		pageNamesU,
		pageNames,
		pageSheets,
		...(documentSheet ? { documentSheet } : {}),
		sheetParts,
		dirtySheets: new Set(),
		longScan: { remaining: options.maxLongScanBytes ?? 64 * 1024 * 1024, memo: new Map() },
		...(options.maxCells === undefined ? {} : { maxCells: options.maxCells }),
	};
}

/** The page a `Pages[name]` qualifier names: by NameU first, as stored formulas do, then by Name. */
export function resolveVisioPage(
	context: VisioRecalculationContext | undefined,
	name: string,
): string | undefined {
	if (!context) return undefined;
	const lower = name.toLowerCase();
	const universal = context.pageNamesU.get(lower);
	if (universal !== undefined) return universal ?? undefined;
	return context.pageNames.get(lower) ?? undefined;
}

/** A reference to another page or the document that cannot be followed here. */
export class UnresolvedReference extends Error {}

const key = (cell: { pageId: string; shapeId: string; cell: string }) =>
	`${cell.pageId}\0${cell.shapeId}\0${cell.cell.toLowerCase()}`;

/** The cell key a reference reads, from the cell that holds it. */
export function referenceKey(
	reference: VisioFormulaReference,
	owner: { pageId: string; shapeId: string },
	context: VisioRecalculationContext | undefined,
): string {
	if (reference.sheet === 'doc') {
		if (!context?.documentSheet)
			throw new UnresolvedReference('The document sheet is not available.');
		return key({ pageId: DOCUMENT_PAGE, shapeId: '', cell: reference.cell });
	}
	let pageId = owner.pageId;
	if (reference.page !== undefined) {
		const found = resolveVisioPage(context, reference.page);
		if (!found) throw new UnresolvedReference(`Page "${reference.page}" cannot be resolved.`);
		pageId = found;
	}
	return key({
		pageId,
		shapeId: reference.sheet === 'page' ? '' : (reference.shapeId ?? owner.shapeId),
		cell: reference.cell,
	});
}

export interface CrossPageReads {
	pages: Set<string>;
	document: boolean;
}

/** A longer formula cannot be parsed, so it names nothing a recalculation could follow. */
export const MAX_FORMULA = 8192;

/** Whether a formula may name another page or the document; one too long to read may. */
export const namesOtherSheet = (formula: string | null): boolean =>
	!!formula && (formula.length > MAX_FORMULA || /pages\s*\[|thedoc\s*!/i.test(formula));

/** The pages and document one formula names, by a linear textual scan with no parsing. */
function scanFormula(
	formula: string,
	into: CrossPageReads | undefined,
): CrossPageReads | undefined {
	let result = into;
	// Case folding can change string length, so scan the original formula for offsets.
	// Include strings here because INDIRECT may turn a string into a reference.
	for (const match of formula.matchAll(/pages/gi)) {
		const qualifier = readPageQualifier(formula, match.index);
		if (qualifier)
			(result ??= { pages: new Set(), document: false }).pages.add(qualifier.name.toLowerCase());
	}
	if (/\bTheDoc\s*!/i.test(formula))
		(result ??= { pages: new Set(), document: false }).document = true;
	return result;
}

/**
 * What a formula too long to parse names. The scan is linear, a formula is scanned once per
 * transaction, and the characters scanned are bounded; a transaction past its bound is refused.
 */
export function longFormulaReads(
	formula: string,
	scan: LongFormulaScan | undefined,
): CrossPageReads | undefined {
	const known = scan?.memo.get(formula);
	if (known !== undefined) return known ?? undefined;
	if (scan) {
		scan.remaining -= formula.length;
		if (scan.remaining < 0)
			fail(
				'LIMIT_FORMULA_SCAN',
				'The formulas of this drawing are too long to scan for page reads.',
			);
	}
	const found = scanFormula(formula, undefined);
	scan?.memo.set(formula, found ?? null);
	return found;
}

/**
 * What the formulas under `root` read outside their own page, by a linear textual scan with no
 * parsing. Page names are lower-cased. `into` accumulates across several roots (a page and its sheet).
 */
export function crossPageReads(
	root: Element,
	check?: () => void,
	into?: CrossPageReads,
	scan?: LongFormulaScan,
): CrossPageReads | undefined {
	let result = into;
	const merge = (found: CrossPageReads | undefined) => {
		if (!found) return;
		result ??= { pages: new Set(), document: false };
		for (const name of found.pages) result.pages.add(name);
		if (found.document) result.document = true;
	};
	const stack: Element[] = [root];
	while (stack.length) {
		check?.();
		const node = stack.pop()!;
		const formula = node.getAttribute('F');
		if (formula && formula.length > MAX_FORMULA) merge(longFormulaReads(formula, scan));
		else if (formula && formula.length > 6) result = scanFormula(formula, result);
		for (let child = node.firstChild; child; child = child.nextSibling)
			if (child.nodeType === 1) stack.push(child as Element);
	}
	return result;
}

/** Let recalculations over `roots` resolve other pages and the document, as Visio does. */
export async function registerVisioRecalculationContext(
	pkg: VisioPackage,
	roots: ReadonlyMap<string, Element>,
	maxLongScanBytes?: number,
): Promise<void> {
	const documentPart = await related(pkg, '', 'document');
	const pagesPart = documentPart && (await related(pkg, documentPart, 'pages', false));
	if (!documentPart || !pagesPart) return;
	setVisioRecalculationContext(
		roots,
		createVisioRecalculationContext(
			await visioXml(pkg, pagesPart, 'Pages'),
			await visioXml(pkg, documentPart, 'VisioDocument'),
			{
				pagesPath: pagesPart,
				documentPath: documentPart,
				...(maxLongScanBytes === undefined ? {} : { maxLongScanBytes }),
				maxCells: editMaxCells(pkg.maxXmlHeapBytes),
			},
		),
	);
}
