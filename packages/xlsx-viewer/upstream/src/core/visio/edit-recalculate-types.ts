import { fail } from './package-common';
import type { parseVisioFormula, VisioFormulaValue } from './formula';
import type { VisioRecalculationContext } from './edit-recalculate-context';

export interface VisioCellKey {
	pageId: string;
	shapeId: string;
	cell: string;
}
export interface VisioRecalculationOptions {
	/** Page names and the page and document sheets that cross-page references resolve against. */
	context?: VisioRecalculationContext;
	/**
	 * Index the formulas of the page and document sheets too. A recalculation does (`follow`), and so
	 * do the checks that a removed shape is unreferenced; a preflight of another edit does not, so a
	 * sheet formula no edit reaches never refuses it.
	 */
	storedSheets?: boolean;
	/** Pages indexed only to read their values: formula markup the index cannot place is ignored. */
	looseFormulas?: ReadonlySet<string>;
	pageContext?: ReadonlyMap<string, { pageNumber: number; pageCount: number }>;
	maxCells?: number;
	maxAffectedCells?: number;
	maxSteps?: number;
	maxDepth?: number;
	check?: () => void;
	/** Internal post-proof authorization of explicit local master move leaves only. */
	masterMovePins?: ReadonlySet<Element>;
	/** Internal authorization after proving an unglued local straight-line edit. */
	lineEditShapes?: ReadonlySet<Element>;
	/** Internal authorization of proven owned dynamic-glue connectors and their 2D targets. */
	glueShapes?: ReadonlySet<Element>;
	/** Internal authorization of the proven local parent-group Angle leaf only. */
	groupRotationCells?: ReadonlySet<Element>;
	/** Internal group-resize scope: read-only dependency discovery, or a proven local writer. */
	groupResizeShapes?: ReadonlySet<Element>;
	/**
	 * A cell caught in a dependency cycle keeps its cached value and is reported in `diagnostics`
	 * instead of refusing the whole recalculation. Default: refuse.
	 */
	cycles?: 'refuse' | 'keep';
	/**
	 * `affected`: a cell whose formula cannot be analysed (dynamic functions, unknown functions)
	 * is indexed as unevaluable instead of failing the whole index, so it refuses an edit only when
	 * the edit reaches it. A cell that may read cells its text does not name is assumed to be
	 * reached by every edit on its page. Default `document`: such a cell fails the index.
	 */
	scope?: 'document' | 'affected';
	/**
	 * Follow what the evaluator cannot prove statically instead of refusing: a computed INDIRECT or
	 * EVALCELL is resolved while evaluating, a function it cannot run keeps the cached result (and is
	 * reported in `diagnostics`), and a cell of a grouped, instanced or connected shape that the edit
	 * does not reach is read as an input. Set by `recalculateVisioCells`; other callers keep refusing.
	 */
	follow?: boolean;
	/** Receives one entry per cell that kept its cache because of a cycle. */
	diagnostics?: { code: string; message: string }[];
	/** The plain text of a shape for `TheText` readers; recalculation fills it from the pages. */
	textOf?: (pageId: string, shapeId: string) => string | undefined;
	/** `follow` only: the cells the edit reaches; any other cell of an unsafe shape is an input. */
	affected?: ReadonlySet<string>;
}
export interface IndexedCell extends VisioCellKey {
	node?: Element;
	formula?: ReturnType<typeof parseVisioFormula>;
	dependencies: string[];
	unsafe: boolean;
	/** Why the cell cannot be evaluated, when its formula was indexed as unevaluable. */
	refusal?: string;
	/** The formula may read cells it does not name: any edit on its page may reach it. */
	opaque?: boolean;
	/** `follow` only: the formula cannot be run here; its cached result stands in. */
	keepCache?: boolean;
	/** Literal category labels proven in this formula's own sheet. */
	shapeCategories?: readonly string[];
	/** The formula reads a page or the document that cannot be resolved: reported once per edit. */
	crossUnresolved?: boolean;
	/** `follow` only: the cell sits on an unsafe shape but is a plain input when no edit reaches it. */
	fixedInput?: boolean;
	/** An Inh cache can omit the unit declared by its master. */
	inheritedUnit?: string;
	/** The cell sits on a page or document sheet stored outside the page parts, and is rewritten there. */
	stored?: 'pages' | 'document';
	unit: VisioFormulaValue['unit'];
}
export const cellContexts = new WeakMap<object, VisioRecalculationContext>();
/** The context a cell index was built with. */
export const indexContext = (cells: object) => cellContexts.get(cells);
export const key = (cell: VisioCellKey) =>
	`${cell.pageId}\0${cell.shapeId}\0${cell.cell.toLowerCase()}`;
export function parseKey(id: string): [string, string, string] {
	const first = id.indexOf('\0');
	const second = id.indexOf('\0', first + 1);
	return [id.slice(0, first), id.slice(first + 1, second), id.slice(second + 1)];
}
export function bound(value: number | undefined, fallback: number): number {
	const result = value ?? fallback;
	if (!Number.isSafeInteger(result) || result < 1)
		fail('INVALID_LIMITS', 'Invalid recalculation limit.');
	return result;
}
export function cellUnit(name: string, relative: boolean): VisioFormulaValue['unit'] {
	if (/^(Angle|TxtAngle)$/i.test(name)) return 'angle';
	if (
		/^(PageWidth|PageHeight|PageScale|DrawingScale|LineToLine[XY]|[XY](GridSpacing|GridOrigin|RulerOrigin))$/i.test(
			name,
		)
	)
		return 'length';
	if (
		/^(Width|Height|PinX|PinY|LocPinX|LocPinY|BeginX|BeginY|EndX|EndY|TxtPinX|TxtPinY|TxtWidth|TxtHeight|TxtLocPinX|TxtLocPinY|LineWeight|Rounding|ImgOffsetX|ImgOffsetY|ImgWidth|ImgHeight)$/i.test(
			name,
		)
	)
		return 'length';
	return !relative && /\.[XY]\d+$/i.test(name) ? 'length' : 'scalar';
}
/** TRUE and FALSE parse as names; they are the ShapeSheet constants 1 and 0, not cells. */
export const isBooleanLiteral = (ref: { shapeId?: string; cell: string }): boolean =>
	ref.shapeId === undefined && /^(true|false)$/i.test(ref.cell);
