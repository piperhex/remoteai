import { dateTimePartFunctions } from './formula-extra-functions';
import { shapeCategoryRow } from './edit-recalculate-category';
import { themeInputs } from './formula-theme';
import { numericFormulaFunctions } from './formula-numeric-functions';
import { isTheText, textNumberFunctions, textResultFunctions } from './formula-text-functions';
import { FRAME_INPUTS, literalIndirectTarget } from './formula-indirect';
import { mathFormulaFunctions } from './formula-math-functions';
import { formulaFailure, formulaLimit, parseVisioFormula } from './formula';
import type { VisioFormulaAst, VisioFormulaLimits, VisioFormulaReference } from './formula';

export const explicitRgbReaders = ['RED', 'GREEN', 'BLUE', 'SAT', 'LUM', 'HUE'];

export function directRgbArgument(node: VisioFormulaAst | undefined) {
	if (node?.kind !== 'call' || node.args.length !== 1 || !explicitRgbReaders.includes(node.name))
		return undefined;
	const argument = node.args[0];
	return argument?.kind === 'call' && argument.name === 'RGB' && argument.args.length === 3
		? argument
		: undefined;
}

export const supported = new Set([
	...explicitRgbReaders,
	'GUARD',
	'IF',
	'ABS',
	'MIN',
	'MAX',
	'BOUND',
	'SQRT',
	'SIN',
	'COS',
	'TAN',
	'ATAN2',
	'SIGN',
	'PI',
	'PAGENUMBER',
	'PAGECOUNT',
	'PNT',
	'PNTX',
	'PNTY',
	'ISERROR',
	'IFERROR',
	'ISERR',
	'ISERRNA',
	'ISERRVALUE',
	'IS1D',
	'TYPE',
	'NA',
	'INDIRECT',
	'EVALCELL',
	'DATE',
	'DATETIME',
	'DATEVALUE',
	'TIME',
	'TIMEVALUE',
	'WEEKDAY',
	...dateTimePartFunctions,
	'ANGLETOLOC',
	'LOCTOPAR',
	'SHEETREF',
	...textNumberFunctions,
	...textResultFunctions,
	...numericFormulaFunctions,
	...mathFormulaFunctions,
]);
// Known pure functions may be independent of an edit even when evaluation is unsupported.
const staticUnsupported = new Set([
	// These read the font table by name, not a hidden ShapeSheet reference.
	// Keep evaluation unsupported: identifiers depend on the document/system.
	// https://learn.microsoft.com/en-us/office/client-developer/visio/font-function
	'FONT',
	// FONTTOID is the legacy font-ID lookup used before FONT.
	// https://learn.microsoft.com/en-us/office/client-developer/visio/fonttoid-function
	'FONTTOID',
	// USE names a master (a data graphic's, by name or GUID) and reads no ShapeSheet cell.
	'USE',
	// Page-name lookup has explicit arguments but returns a string, outside numeric evaluation.
	'PAGENAME',
	// Text-field functions read document properties or the clock, never ShapeSheet cells.
	// https://learn.microsoft.com/en-us/office/client-developer/visio/now-function
	'NOW',
	'DOCCREATION',
	'DOCLASTSAVE',
	'DOCLASTEDIT',
	'DOCLASTPRINT',
	'TITLE',
	'SUBJECT',
	'CREATOR',
	'KEYWORDS',
	'DESCRIPTION',
	'CATEGORY',
	'COMPANY',
	'MANAGER',
	// POLYLINE encodes explicitly supplied geometry data; affected expressions
	// still require the geometry evaluator and are rejected by numeric recalculation.
	// https://learn.microsoft.com/en-us/office/client-developer/visio/polyline-function
	'POLYLINE',
	// NURBS likewise carries explicit control points (curved connectors write literal ones).
	// https://learn.microsoft.com/en-us/office/client-developer/visio/nurbs-function
	'NURBS',
	'LOG',
	'AND',
	'OR',
	'NOT',
	'RGB',
	'HSL',
	'THEMEGUARD',
	'THEMEVAL',
	'THEME',
	'ISTHEMED',
	'BITAND',
	'BITOR',
	'BITXOR',
	'TINT',
	'MSOTINT',
	'SHADE',
	'LUMDIFF',
	// Reads an argument of the master the shape was dropped from; pure, evaluated in master scope.
	'ARG',
]);
// These functions can introduce references that cannot be identified from argument ASTs.
const dynamic = new Set([
	'EVALCELL',
	'EVALTEXT',
	'DEPENDSON',
	'SETATREF',
	'SETATREFEXPR',
	'SETATREFEVAL',
	'GETREF',
	'REF',
	'SHAPETEXT',
	'CALLOUTTARGET',
	'CONTAINERSHEETREF',
	'MEMBERSHEETREF',
	'PARENT',
	'PAR',
]);
// These functions read the Visio user's locale, never a ShapeSheet cell.
const localeSeparator = (name: string) => name === 'DECIMALSEP' || name === 'LISTSEP';
/** A function the analyser classifies by name, whether or not it can evaluate it. */
export const isClassifiedVisioFunction = (name: string): boolean =>
	supported.has(name) || staticUnsupported.has(name) || dynamic.has(name) || localeSeparator(name);
export interface VisioFormulaAnalysis {
	references: VisioFormulaReference[];
	unsupportedFunctions: string[];
	dynamic: boolean;
	/**
	 * The formula can read a cell its text does not name (EVALCELL, a computed INDIRECT, a cell of a
	 * returned sheet, an unknown function). A merely dynamic formula still names what it reads.
	 */
	opaque: boolean;
	guarded: boolean;
	/** The functions that made the formula dynamic: what the recalculation decides how to follow. */
	dynamicCalls: string[];
}
/** Functions whose reads cannot be recovered from their arguments. */
const opaqueFunctions = new Set([
	'EVALCELL',
	'EVALTEXT',
	'GETREF',
	'REF',
	'_SHEETCELL',
	// Structure lookups: the result changes when shapes are created, moved or reparented.
	'CONTAINERSHEETREF',
	'MEMBERSHEETREF',
	'CALLOUTTARGET',
	'PARENT',
	'PAR',
]);
export function traverse(
	ast: VisioFormulaAst,
	limits: VisioFormulaLimits,
	visit: (node: VisioFormulaAst, sourceCall?: VisioFormulaAst) => void,
): void {
	const maxNodes = formulaLimit(limits.maxNodes, 1024),
		maxDepth = formulaLimit(limits.maxDepth, 64);
	const queue: [VisioFormulaAst, number, VisioFormulaAst?][] = [[ast, 0]];
	let count = 0;
	while (queue.length) {
		const [node, depth, sourceCall] = queue.pop()!;
		if (++count > maxNodes || depth > maxDepth)
			return formulaFailure('limit', 'Formula analysis limit');
		visit(node, sourceCall);
		if (node.kind === 'unary') queue.push([node.operand, depth + 1]);
		if (node.kind === 'binary') queue.push([node.left, depth + 1], [node.right, depth + 1]);
		if (node.kind === 'call') for (const arg of node.args) queue.push([arg, depth + 1, node]);
	}
}
const analysisCache = new WeakMap<VisioFormulaAst, (VisioFormulaAnalysis | undefined)[]>();

export function analyzeVisioFormula(
	source: string | VisioFormulaAst,
	limits: VisioFormulaLimits = {},
): VisioFormulaAnalysis {
	const ast = typeof source === 'string' ? parseVisioFormula(source, limits) : source;
	const canCache = limits.maxNodes === undefined && limits.maxDepth === undefined;
	const flags =
		(limits.literalIndirect ? 1 : 0) |
		(limits.shapeTextReads ? 2 : 0) |
		(limits.shapeCategories ? 4 : 0);
	if (canCache) {
		const cached = analysisCache.get(ast)?.[flags];
		if (cached) return cached;
	}
	const references = new Map<string, VisioFormulaReference>(),
		unsupportedFunctions = new Set<string>(),
		dynamicCalls = new Set<string>();
	let unsafe = false,
		opaque = false,
		guarded = false;
	traverse(ast, limits, (node, sourceCall) => {
		if (node.kind === 'reference')
			references.set(
				`${node.reference.page ?? ''}|${node.reference.sheet ?? ''}|${node.reference.shapeId ?? ''}!${node.reference.cell.toLowerCase()}`,
				node.reference,
			);
		if (node.kind === 'call') {
			const localCategory = node.name === 'HASCATEGORY' && limits.shapeCategories !== undefined;
			const known = supported.has(node.name) || localCategory;
			const inputs =
				node.name === 'ISTHEMED'
					? ['ColorSchemeIndex']
					: ['THEMEVAL', 'THEME'].includes(node.name)
						? themeInputs
						: localCategory
							? ['User.' + shapeCategoryRow]
							: [];
			for (const cell of inputs) references.set(`!${cell.toLowerCase()}`, { cell });
			for (const cell of FRAME_INPUTS[node.name] ?? [])
				references.set(`!${cell.toLowerCase()}`, { cell });
			if (node.name === 'INDIRECT') {
				// A literal address is an ordinary static reference when the caller opts in; a computed one is
				// never provable, and by default every INDIRECT stays dynamic.
				const target = literalIndirectTarget(node);
				if (target && limits.literalIndirect)
					references.set(`${target.shapeId ?? ''}!${target.cell.toLowerCase()}`, target);
				else {
					unsafe = true;
					opaque = true;
					dynamicCalls.add('INDIRECT');
				}
			}
			// RGB is evaluable here only as the immediate, explicitly constructed input of a
			// color component reader. Its standalone palette-index behavior remains unsupported.
			if (!known && !(node.name === 'RGB' && directRgbArgument(sourceCall) === node))
				unsupportedFunctions.add(node.name);
			const shapeText =
				node.name === 'SHAPETEXT' &&
				limits.shapeTextReads === true &&
				node.args.length === 1 &&
				isTheText(node.args[0]!);
			const staticCall =
				staticUnsupported.has(node.name) || (!node.args.length && localeSeparator(node.name));
			if ((dynamic.has(node.name) && !shapeText) || (!known && !staticCall)) {
				unsafe = true;
				dynamicCalls.add(node.name);
			}
			if (
				opaqueFunctions.has(node.name) ||
				(node.name === 'SHAPETEXT' && !shapeText) ||
				(!known && !staticCall && !dynamic.has(node.name) && node.name !== '_SHEETCALL')
			)
				opaque = true;
			if (node.name === 'GUARD') guarded = true;
		}
	});
	const result: VisioFormulaAnalysis = {
		references: [...references.values()],
		unsupportedFunctions: [...unsupportedFunctions],
		dynamic: unsafe,
		opaque,
		guarded,
		dynamicCalls: [...dynamicCalls],
	};
	if (canCache) {
		let slots = analysisCache.get(ast);
		if (!slots) {
			slots = [];
			analysisCache.set(ast, slots);
		}
		slots[flags] = result;
	}
	return result;
}
