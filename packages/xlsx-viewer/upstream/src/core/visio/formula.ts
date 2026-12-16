import { visioIsoDateSerial } from './date-cache';
import { readPageQualifier } from './formula-page-qualifier';
/** Conservative numeric ShapeSheet interpreter. Values use Visio internal units. */
export type VisioFormulaUnit = 'scalar' | 'length' | 'area' | 'angle' | 'time';
export interface VisioFormulaValue {
	value: number;
	unit: VisioFormulaUnit;
}
export interface VisioFormulaReference {
	shapeId?: string;
	cell: string;
	/** `Pages[name]!`: the name (Name or NameU) of the page read. Only with `qualified`. */
	page?: string;
	/** `ThePage!` (or a bare `Pages[name]!cell`) reads a page sheet, `TheDoc!` the document sheet. */
	sheet?: 'page' | 'doc';
}
export interface VisioFormulaLimits {
	/** Explicit document context, required for numeric page functions. */
	pageNumber?: number;
	pageCount?: number;
	/** Local shape dimensionality, or unknown if the host cannot prove the ShapeSheet. */
	oneDimensional?: () => boolean | undefined;
	/** Native ShapeSheet type number, only when the host proves the sheet kind. */
	objectType?: () => 72 | undefined;
	maxLength?: number;
	maxNodes?: number;
	maxDepth?: number;
	maxSteps?: number;
	/**
	 * Accept page and document qualifiers (`Pages[name]!`, `ThePage!`, `TheDoc!`) on a reference and
	 * report them in `page` and `sheet`. Off by default: callers that read `shapeId` as a shape of
	 * their own page keep refusing such formulas at parse time.
	 */
	qualified?: boolean;
	/**
	 * Analysis only: treat `INDIRECT("literal address")` as a static reference to that cell instead
	 * of a dynamic dependency. Off by default, so every edit guard keeps refusing INDIRECT.
	 */
	literalIndirect?: boolean;
	/**
	 * Analysis only: treat `SHAPETEXT(TheText)` as a static read of that shape's text instead of a
	 * dynamic dependency. Off by default for the same reason as `literalIndirect`.
	 */
	shapeTextReads?: boolean;
	/** Proven literal categories of the local top-level shape; absent for other scopes. */
	shapeCategories?: readonly string[];
	/** The plain text of a `TheText` reference, for the text functions; unknown when undefined. */
	textOf?: (reference: VisioFormulaReference) => string | undefined;
	onStep?: () => void;
	/**
	 * A bare number added to or subtracted from a length is inches, the unit ShapeSheet formulas
	 * are saved in (`Width*0.5+0.0015`). Off by default: callers judging units stay strict.
	 */
	bareLengths?: boolean;
	/**
	 * The extent of the shape's own text, in inches, for `TEXTWIDTH(TheText[, maximum])` and
	 * `TEXTHEIGHT(TheText, width)`. Without it, or when it returns `undefined`, those functions
	 * are unsupported.
	 */
	text?: {
		width(maximum?: number): number | undefined;
		height(width: number): number | undefined;
	};
}
export type VisioFormulaAst =
	| { kind: 'number'; value: number; unit: VisioFormulaUnit }
	| { kind: 'string'; value: string; omitted?: false }
	| { kind: 'string'; value: ''; omitted: true }
	| { kind: 'reference'; reference: VisioFormulaReference }
	| { kind: 'unary'; operator: string; operand: VisioFormulaAst }
	| { kind: 'binary'; operator: string; left: VisioFormulaAst; right: VisioFormulaAst }
	| { kind: 'call'; name: string; args: VisioFormulaAst[] };
export class VisioFormulaError extends Error {
	constructor(
		public readonly code: string,
		message: string,
	) {
		super(message);
		this.name = 'VisioFormulaError';
	}
}
export const formulaFailure = (code: string, message: string): never => {
	throw new VisioFormulaError(code, message);
};
export function formulaLimit(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value < 1 || value > fallback)
		return formulaFailure('limit', 'Invalid or excessive formula limit');
	return value;
}
const units: Record<string, [VisioFormulaUnit, number]> = {
	NUM: ['scalar', 1],
	BOOL: ['scalar', 1],
	DL: ['length', 1],
	DP: ['length', 1],
	DA: ['angle', 1],
	DT: ['length', 1],
	IN: ['length', 1],
	INCH: ['length', 1],
	MM: ['length', 1 / 25.4],
	CM: ['length', 1 / 2.54],
	PT: ['length', 1 / 72],
	FT: ['length', 12],
	DEG: ['angle', Math.PI / 180],
	RAD: ['angle', 1],
	SEC: ['time', 1],
	MIN: ['time', 60],
	HR: ['time', 3600],
};
/** Cached V attributes already contain internal values, so U is a dimension tag only. */
export function visioFormulaCachedValue(value: string, unit?: string): VisioFormulaValue {
	if (unit?.toUpperCase() === 'DATE') {
		const date = visioIsoDateSerial(value);
		if (date !== undefined) return { value: date, unit: 'time' };
	}
	if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()))
		return formulaFailure('value', 'Non-numeric cell cache');
	const numeric = Number(value);
	if (!Number.isFinite(numeric)) return formulaFailure('value', 'Non-finite cell cache');
	if (!unit || unit === 'NUM' || unit === 'BOOL') return { value: numeric, unit: 'scalar' };
	if (unit.toUpperCase() === 'DATE') return { value: numeric, unit: 'time' };
	const definition = Object.hasOwn(units, unit.toUpperCase())
		? units[unit.toUpperCase()]
		: undefined;
	if (!definition) return formulaFailure('unit', `Unsupported unit ${unit}`);
	return { value: numeric, unit: definition[0] };
}
const MAX_PARSE_CACHE = 4096;
const parseCache = new Map<string, VisioFormulaAst>();
const GUID_RE = /\{[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}\}/y;
const NUMBER_RE = /(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/iy;
const UNIT_SUFFIX_RE = /[A-Za-z]+\b/y;
const IDENT_RE = /(?:Sheet\.\d+!)?[A-Za-z_][A-Za-z_0-9]*(?:\.[A-Za-z_0-9]+)*/iy;
const MEMBER_RE = /!([A-Za-z_][A-Za-z_0-9.]*)/y;
const QUALIFIED_FN_RE = /^Sheet\.(\d+)!([A-Za-z_][A-Za-z_0-9]*)$/i;
const SIMPLE_FN_RE = /^[A-Za-z_][A-Za-z_0-9]*$/;
const SHEET_REF_RE = /^Sheet\.(\d+)!(.+)$/i;
const SHEET_QUALIFIER_RE = /(ThePage|TheDoc)\s*!\s*/iy;

export function parseVisioFormula(
	source: string,
	limits: VisioFormulaLimits = {},
): VisioFormulaAst {
	if (source.length > formulaLimit(limits.maxLength, 8192))
		return formulaFailure('limit', 'Formula length limit');
	const canCache = limits.maxNodes === undefined && limits.maxDepth === undefined;
	const cacheKey = limits.qualified ? `\0${source}` : source;
	if (canCache) {
		const cached = parseCache.get(cacheKey);
		if (cached) return cached;
	}
	const maxNodes = formulaLimit(limits.maxNodes, 1024),
		maxDepth = formulaLimit(limits.maxDepth, 64);
	const len = source.length;
	let offset = 0,
		count = 0;
	const whitespace = () => {
		while (offset < len) {
			const c = source.charCodeAt(offset);
			if (c === 32 || c === 9 || c === 10 || c === 13 || (c >= 0x85 && /\s/.test(source[offset]!)))
				offset++;
			else break;
		}
	};
	const node = (ast: VisioFormulaAst): VisioFormulaAst => {
		if (++count > maxNodes) return formulaFailure('limit', 'Formula AST limit');
		return ast;
	};
	const expression = (precedence = 0, depth = 0): VisioFormulaAst => {
		if (depth > maxDepth) return formulaFailure('limit', 'Formula depth limit');
		whitespace();
		let left: VisioFormulaAst;
		const code = offset < len ? source.charCodeAt(offset) : -1;
		if (code === 43 || code === 45) {
			// '+' or '-'
			const char = source[offset++]!;
			left = node({ kind: 'unary', operator: char, operand: expression(4, depth + 1) });
		} else if (code === 40) {
			// '('
			offset++;
			left = expression(0, depth + 1);
			whitespace();
			if (source.charCodeAt(offset++) !== 41)
				return formulaFailure('syntax', 'Expected closing parenthesis');
		} else if (code === 123) {
			// '{': A master's identifier, as `USE({GUID})` names a data graphic: text, never a reference.
			GUID_RE.lastIndex = offset;
			const guid = GUID_RE.exec(source);
			if (!guid) return formulaFailure('syntax', `Unsupported formula token at ${offset}`);
			offset = GUID_RE.lastIndex;
			left = node({ kind: 'string', value: guid[0] });
		} else if (code === 34) {
			// '"'
			offset++;
			const start = offset;
			let close = source.indexOf('"', offset);
			if (close < 0) return formulaFailure('syntax', 'Unterminated formula string');
			let value: string;
			if (source.charCodeAt(close + 1) !== 34) {
				value = source.slice(start, close);
				offset = close + 1;
			} else {
				value = '';
				let chunkStart = start;
				let closed = false;
				while (close >= 0) {
					if (source.charCodeAt(close + 1) === 34) {
						value += source.slice(chunkStart, close + 1);
						chunkStart = close + 2;
						close = source.indexOf('"', chunkStart);
					} else {
						value += source.slice(chunkStart, close);
						offset = close + 1;
						closed = true;
						break;
					}
				}
				if (!closed) return formulaFailure('syntax', 'Unterminated formula string');
			}
			left = node({ kind: 'string', value });
		} else {
			let number: RegExpExecArray | null = null;
			if ((code >= 48 && code <= 57) || code === 46) {
				NUMBER_RE.lastIndex = offset;
				number = NUMBER_RE.exec(source);
			}
			if (number) {
				offset = NUMBER_RE.lastIndex;
				whitespace();
				const nextCode = offset < len ? source.charCodeAt(offset) : -1;
				let unit: VisioFormulaUnit = 'scalar',
					scale = 1;
				if ((nextCode >= 65 && nextCode <= 90) || (nextCode >= 97 && nextCode <= 122)) {
					UNIT_SUFFIX_RE.lastIndex = offset;
					const suffix = UNIT_SUFFIX_RE.exec(source);
					if (suffix) {
						const upper = suffix[0].toUpperCase();
						const definition = Object.hasOwn(units, upper) ? units[upper] : undefined;
						if (!definition) return formulaFailure('unit', `Unsupported unit ${suffix[0]}`);
						[unit, scale] = definition;
						offset = UNIT_SUFFIX_RE.lastIndex;
					}
				} else if (nextCode === 37) {
					// '%' percentage literal, as stencil style sheets write transparency: `0%`.
					scale = 0.01;
					offset++;
				}
				const value = Number(number[0]) * scale;
				if (!Number.isFinite(value)) return formulaFailure('value', 'Non-finite literal');
				left = node({ kind: 'number', value, unit });
			} else {
				let page: string | undefined, sheet: 'page' | 'doc' | undefined;
				if (limits.qualified) {
					const pageQualifier = readPageQualifier(source, offset);
					if (pageQualifier) {
						page = pageQualifier.name;
						offset = pageQualifier.end;
					}
					SHEET_QUALIFIER_RE.lastIndex = offset;
					const sheetQualifier = SHEET_QUALIFIER_RE.exec(source);
					if (sheetQualifier && !(page !== undefined && /^thedoc$/i.test(sheetQualifier[1]!))) {
						sheet = /^thedoc$/i.test(sheetQualifier[1]!) ? 'doc' : 'page';
						offset = SHEET_QUALIFIER_RE.lastIndex;
					}
				}
				IDENT_RE.lastIndex = offset;
				const identifier = IDENT_RE.exec(source);
				if (!identifier) return formulaFailure('syntax', `Unsupported formula token at ${offset}`);
				offset = IDENT_RE.lastIndex;
				whitespace();
				if (source.charCodeAt(offset) === 40) {
					// '('
					const ident = identifier[0];
					if (page !== undefined || sheet)
						return formulaFailure('syntax', 'Qualified function calls are unsupported');
					const qualified = ident.includes('!') ? QUALIFIED_FN_RE.exec(ident) : null;
					if (!qualified && !SIMPLE_FN_RE.test(ident))
						return formulaFailure('syntax', 'Qualified function names are unsupported');
					offset++;
					const args: VisioFormulaAst[] = [];
					whitespace();
					if (source.charCodeAt(offset) !== 41) {
						for (;;) {
							whitespace();
							// Keep empty-text behaviour while retaining the omitted slot for optional arguments.
							const next = source.charCodeAt(offset);
							args.push(
								next === 44 || next === 41
									? node({ kind: 'string', value: '', omitted: true })
									: expression(0, depth + 1),
							);
							whitespace();
							if (source.charCodeAt(offset) !== 44) break;
							offset++;
						}
					}
					if (source.charCodeAt(offset++) !== 41)
						return formulaFailure('syntax', 'Expected function closing parenthesis');
					left = node({
						kind: 'call',
						name: (qualified ? qualified[2]! : ident).toUpperCase(),
						args,
					});
					// `Sheet.2!SheetRef()` calls a function on another sheet; `CONTAINERSHEETREF(1)!User.X`
					// reads a cell of the sheet a function returns. Neither can be evaluated here.
					if (qualified)
						left = node({
							kind: 'call',
							name: '_SHEETCALL',
							args: [node({ kind: 'string', value: qualified[1]! }), left],
						});
					whitespace();
					if (source.charCodeAt(offset) === 33) {
						MEMBER_RE.lastIndex = offset;
						const member = MEMBER_RE.exec(source);
						if (member) {
							offset = MEMBER_RE.lastIndex;
							left = node({
								kind: 'call',
								name: '_SHEETCELL',
								args: [left, node({ kind: 'string', value: member[1]! })],
							});
						}
					}
				} else {
					const ident = identifier[0];
					const ref = ident.includes('!') ? SHEET_REF_RE.exec(ident) : null;
					if (ref && sheet)
						return formulaFailure(
							'syntax',
							'A shape cannot be named after a page or document sheet',
						);
					const reference: VisioFormulaReference = ref
						? { shapeId: ref[1]!, cell: ref[2]! }
						: { cell: ident };
					if (page !== undefined) reference.page = page;
					if (sheet) reference.sheet = sheet;
					else if (page !== undefined && !ref) reference.sheet = 'page';
					left = node({ kind: 'reference', reference });
				}
			}
		}
		for (;;) {
			whitespace();
			if (offset >= len) break;
			const opCode = source.charCodeAt(offset);
			let operator: string;
			let rank: number;
			let opLen = 1;
			if (opCode === 43) {
				operator = '+';
				rank = 3;
			} else if (opCode === 45) {
				operator = '-';
				rank = 3;
			} else if (opCode === 42) {
				operator = '*';
				rank = 4;
			} else if (opCode === 47) {
				operator = '/';
				rank = 4;
			} else if (opCode === 61) {
				operator = '=';
				rank = 1;
			} else if (opCode === 60) {
				const next = source.charCodeAt(offset + 1);
				if (next === 61) {
					operator = '<=';
					opLen = 2;
				} else if (next === 62) {
					operator = '<>';
					opLen = 2;
				} else operator = '<';
				rank = 1;
			} else if (opCode === 62) {
				if (source.charCodeAt(offset + 1) === 61) {
					operator = '>=';
					opLen = 2;
				} else operator = '>';
				rank = 1;
			} else if (opCode === 33) {
				if (source.charCodeAt(offset + 1) === 61) {
					operator = '!=';
					opLen = 2;
					rank = 1;
				} else break;
			} else if (opCode === 38) {
				operator = '&';
				rank = 2;
			} else if (opCode === 94) {
				operator = '^';
				rank = 5;
			} else break;
			if (rank <= precedence) break;
			offset += opLen;
			left = node({
				kind: 'binary',
				operator,
				left,
				right: expression(opCode === 94 ? rank - 1 : rank, depth + 1),
			});
		}
		return left;
	};
	whitespace();
	if (source.charCodeAt(offset) === 61) offset++;
	const ast = expression();
	whitespace();
	if (offset !== len) return formulaFailure('syntax', `Trailing formula content at ${offset}`);
	if (canCache) {
		if (parseCache.size >= MAX_PARSE_CACHE) parseCache.clear();
		parseCache.set(cacheKey, ast);
	}
	return ast;
}

export { analyzeVisioFormula, evaluateVisioFormula } from './formula-evaluate';
