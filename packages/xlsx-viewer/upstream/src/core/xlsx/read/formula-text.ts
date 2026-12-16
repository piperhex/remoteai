import { decodeXstring } from '../../xml/xstring';
import { encodeXstring } from '../../xml/xstring';
import { translateFormula } from '../formula/transform';
import {
	fromStoredParameters,
	fromStoredSyntax,
	toStoredParameters,
	toStoredSyntax,
} from './formula-storage';

/**
 * Functions added after Excel 2007. Files store them with an `_xlfn.` prefix (FILTER and SORT
 * with `_xlfn._xlws.`); the model keeps the plain name and the writer adds the prefix back.
 */
const FUTURE_FUNCTIONS = new Set(
	(
		'AGGREGATE BETA.DIST BETA.INV BINOM.DIST BINOM.INV CEILING.PRECISE CHISQ.DIST CHISQ.DIST.RT ' +
		'CHISQ.INV CHISQ.INV.RT CHISQ.TEST CONFIDENCE.NORM CONFIDENCE.T COVARIANCE.P COVARIANCE.S ' +
		'ERF.PRECISE ERFC.PRECISE EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FLOOR.PRECISE ' +
		'GAMMA.DIST GAMMA.INV GAMMALN.PRECISE HYPGEOM.DIST LOGNORM.DIST LOGNORM.INV MODE.MULT MODE.SNGL ' +
		'NEGBINOM.DIST NETWORKDAYS.INTL NORM.DIST NORM.INV NORM.S.DIST NORM.S.INV PERCENTILE.EXC ' +
		'PERCENTILE.INC PERCENTRANK.EXC PERCENTRANK.INC POISSON.DIST QUARTILE.EXC QUARTILE.INC RANK.AVG ' +
		'RANK.EQ STDEV.P STDEV.S T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST VAR.P VAR.S ' +
		'WEIBULL.DIST WORKDAY.INTL ACOT ACOTH ARABIC BASE BINOM.DIST.RANGE BITAND BITLSHIFT BITOR ' +
		'BITRSHIFT BITXOR CEILING.MATH COMBINA COT COTH CSC CSCH DAYS DECIMAL ENCODEURL FILTERXML ' +
		'FLOOR.MATH FORMULATEXT GAMMA GAUSS IFNA IMCOSH IMCOT IMCSC IMCSCH IMSEC IMSECH IMSINH IMTAN ' +
		'ISFORMULA ISOWEEKNUM MUNIT NUMBERVALUE PDURATION PERMUTATIONA PHI RRI SEC SECH SHEET SHEETS ' +
		'SKEW.P UNICHAR UNICODE WEBSERVICE XOR CONCAT FORECAST.ETS FORECAST.ETS.CONFINT ' +
		'FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR IFS MAXIFS MINIFS SWITCH TEXTJOIN ' +
		'XLOOKUP XMATCH FILTER SORT SORTBY UNIQUE SEQUENCE RANDARRAY LET LAMBDA TEXTBEFORE TEXTAFTER ' +
		'TEXTSPLIT VSTACK HSTACK TAKE DROP CHOOSEROWS CHOOSECOLS TOCOL TOROW WRAPROWS WRAPCOLS EXPAND ' +
		'ARRAYTOTEXT VALUETOTEXT ISOMITTED BYROW BYCOL MAP REDUCE SCAN MAKEARRAY IMAGE GROUPBY PIVOTBY ' +
		'PERCENTOF REGEXTEST REGEXEXTRACT REGEXREPLACE TRIMRANGE ANCHORARRAY SINGLE STOCKHISTORY ' +
		'FIELDVALUE'
	).split(' '),
);
const WORKSHEET_PREFIXED = new Set(['FILTER', 'SORT']);

const isIdentStart = (c: number): boolean =>
	(c >= 65 && c <= 90) ||
	(c >= 97 && c <= 122) ||
	(c >= 48 && c <= 57) ||
	c === 95 ||
	c === 36 ||
	c === 92 ||
	c === 46;

const isIdentPart = (c: number): boolean => isIdentStart(c) || c === 63;

type TokenVisitor = (token: string, nextIsOpen: boolean) => string | undefined;

/**
 * Walks a formula outside string literals, quoted sheet names and structured-reference
 * brackets, offering every identifier-like token to `visit`; tokens it declines are copied.
 */
function rewrite(formula: string, visit: TokenVisitor): string {
	const len = formula.length;
	let out = '';
	let copied = 0;
	let i = 0;
	while (i < len) {
		const code = formula.charCodeAt(i);
		if (code === 34 || code === 39) {
			let j = i + 1;
			while (j < len) {
				if (formula.charCodeAt(j) === code) {
					if (j + 1 < len && formula.charCodeAt(j + 1) === code) j += 2;
					else break;
				} else j++;
			}
			i = j + 1;
			continue;
		}
		if (code === 91) {
			let depth = 0;
			let j = i;
			for (; j < len; j++) {
				const c = formula.charCodeAt(j);
				if (c === 91) depth++;
				else if (c === 93 && --depth === 0) break;
			}
			i = j + 1;
			continue;
		}
		if (isIdentStart(code)) {
			let j = i + 1;
			while (j < len && isIdentPart(formula.charCodeAt(j))) j++;
			const nextIsOpen = j < len && formula.charCodeAt(j) === 40;
			if (nextIsOpen) {
				const token = formula.slice(i, j);
				const replacement = visit(token, true);
				if (replacement !== undefined) {
					out += formula.slice(copied, i) + replacement;
					copied = j;
				}
			}
			i = j;
			continue;
		}
		i++;
	}
	return copied === 0 ? formula : out + formula.slice(copied);
}

/**
 * Removes `_xlfn.` / `_xlws.` function prefixes and `_xlpm.` parameter prefixes (and turns
 * `ANCHORARRAY(A1)` back into `A1#`).
 */
export function stripFuturePrefixes(formula: string): string {
	if (!formula.includes('_xl')) return formula;
	const plain = formula.includes('(')
		? rewrite(formula, (token, nextIsOpen) => {
				if (!nextIsOpen) return undefined;
				const stripped = token.replace(/^(_xlfn\.)?(_xlws\.)?/i, '');
				return stripped === token ? undefined : stripped;
			})
		: formula;
	return fromStoredParameters(fromStoredSyntax(plain));
}

function hasStoredSyntaxHint(formula: string): boolean {
	const len = formula.length;
	for (let i = 0; i < len; i++) {
		const c = formula.charCodeAt(i);
		if (c === 35 /* # */ || c === 64 /* @ */) return true;
		if (c === 46 /* . */ && i + 1 < len) {
			const next = formula.charCodeAt(i + 1);
			if (
				(next >= 65 && next <= 90) ||
				(next >= 97 && next <= 122) ||
				next === 95 ||
				next === 91 ||
				next === 92 ||
				next >= 0x80
			) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Adds `_xlfn.` prefixes to post-2007 functions and `_xlpm.` to LET and LAMBDA names, as Excel
 * expects them in the file, writing the spill operator `A1#` as `ANCHORARRAY(A1)` and `@x` as
 * `SINGLE(x)`.
 */
export function addFuturePrefixes(formula: string): string {
	const hasOpen = formula.includes('(');
	const hasSyntax = hasStoredSyntaxHint(formula);
	if (!hasOpen && !hasSyntax) return formula;
	let stored = hasSyntax ? toStoredSyntax(formula) : formula;
	if (!hasOpen && !stored.includes('(')) return stored;
	let needsParams = false;
	const prefixed = rewrite(stored, (token, nextIsOpen) => {
		if (!nextIsOpen) return undefined;
		const upper = token.toUpperCase();
		if (upper === 'LET' || upper === 'LAMBDA') needsParams = true;
		if (!FUTURE_FUNCTIONS.has(upper)) return undefined;
		return WORKSHEET_PREFIXED.has(upper) ? `_xlfn._xlws.${token}` : `_xlfn.${token}`;
	});
	if (!needsParams) return prefixed;
	stored = toStoredParameters(stored);
	return rewrite(stored, (token, nextIsOpen) => {
		if (!nextIsOpen) return undefined;
		const upper = token.toUpperCase();
		if (!FUTURE_FUNCTIONS.has(upper)) return undefined;
		return WORKSHEET_PREFIXED.has(upper) ? `_xlfn._xlws.${token}` : `_xlfn.${token}`;
	});
}

/**
 * Moves the relative references of a formula by `dRow` rows and `dCol` columns, as Excel does
 * when a shared formula applies to another cell. Absolute (`$`) parts stay put; references
 * pushed off the grid become `#REF!`. Kept for compatibility: an alias of the formula module's
 * {@link translateFormula}.
 */
export function translateReferences(formula: string, dRow: number, dCol: number): string {
	return translateFormula(formula, dRow, dCol);
}

/**
 * A formula as a file stores it (`ST_Formula`, an `ST_Xstring`) read into the model: `_xHHHH_`
 * escapes decoded (Excel saves `"a_x0041_"` as `"a_x005F_x0041_"`), then the prefixes stripped.
 */
export const readFormulaText = (stored: string): string =>
	stripFuturePrefixes(decodeXstring(stored));

/** The model's formula as a file stores it: prefixes added, then `_x` escaped as Excel does. */
export const writeFormulaText = (formula: string): string =>
	encodeXstring(addFuturePrefixes(formula));
