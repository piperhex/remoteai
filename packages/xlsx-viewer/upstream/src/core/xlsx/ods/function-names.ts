// Function names between Excel and OpenFormula (ODFF). The tables follow Excel 16's own .ods export
// (SaveAs format 60, recorded by `__fixtures__/ods/probe-function-names.ps1`): Excel 2010 statistical
// functions keep the ODFF spelling of their older twin, the right-tailed and legacy ones take the
// `LEGACY.` prefix, and the functions ODFF never defined take `COM.MICROSOFT.`.

/** Excel names that ODFF spells differently (and without a prefix). */
const WRITE_RENAMES: Record<string, string> = {
	'NORM.DIST': 'NORMDIST',
	'NORM.INV': 'NORMINV',
	'NORM.S.INV': 'LEGACY.NORMSINV',
	'T.INV.2T': 'TINV',
	'CHISQ.DIST': 'CHISQDIST',
	'CHISQ.DIST.RT': 'LEGACY.CHIDIST',
	'CHISQ.INV': 'CHISQINV',
	'CHISQ.INV.RT': 'LEGACY.CHIINV',
	'CHISQ.TEST': 'LEGACY.CHITEST',
	'F.DIST': 'FDIST',
	'F.DIST.RT': 'LEGACY.FDIST',
	'F.INV': 'FINV',
	'F.INV.RT': 'LEGACY.FINV',
	'BINOM.DIST': 'BINOMDIST',
	'BINOM.INV': 'CRITBINOM',
	'GAMMA.DIST': 'GAMMADIST',
	'GAMMA.INV': 'GAMMAINV',
	'GAMMALN.PRECISE': 'GAMMALN',
	'BETA.DIST': 'BETADIST',
	'BETA.INV': 'BETAINV',
	'EXPON.DIST': 'EXPONDIST',
	'HYPGEOM.DIST': 'HYPGEOMDIST',
	'LOGNORM.DIST': 'LOGNORMDIST',
	'LOGNORM.INV': 'LOGINV',
	'POISSON.DIST': 'POISSON',
	'WEIBULL.DIST': 'WEIBULL',
	'CONFIDENCE.NORM': 'CONFIDENCE',
	'COVARIANCE.P': 'COVAR',
	'MODE.SNGL': 'MODE',
	'RANK.EQ': 'RANK',
	'PERCENTILE.INC': 'PERCENTILE',
	'QUARTILE.INC': 'QUARTILE',
	'PERCENTRANK.INC': 'PERCENTRANK',
	'STDEV.S': 'STDEV',
	'STDEV.P': 'STDEVP',
	'VAR.S': 'VAR',
	'VAR.P': 'VARP',
	'SKEW.P': 'SKEWP',
	'Z.TEST': 'ZTEST',
	'ERFC.PRECISE': 'ERFC',
	FORMULATEXT: 'FORMULA',
	CHIDIST: 'LEGACY.CHIDIST',
	CHIINV: 'LEGACY.CHIINV',
	CHITEST: 'LEGACY.CHITEST',
	NORMSDIST: 'LEGACY.NORMSDIST',
	NORMSINV: 'LEGACY.NORMSINV',
	TDIST: 'LEGACY.TDIST',
	FDIST: 'LEGACY.FDIST',
	FINV: 'LEGACY.FINV',
};

/** Excel names with no ODFF twin, written with the `COM.MICROSOFT.` prefix. */
const MICROSOFT = new Set(
	(
		'CONCAT IFS MAXIFS MINIFS SWITCH TEXTJOIN XLOOKUP XMATCH FILTER SORT SORTBY UNIQUE SEQUENCE ' +
		'RANDARRAY LET LAMBDA TEXTBEFORE TEXTAFTER TEXTSPLIT VSTACK HSTACK TAKE DROP CHOOSEROWS ' +
		'CHOOSECOLS TOCOL TOROW WRAPROWS WRAPCOLS EXPAND ARRAYTOTEXT VALUETOTEXT BYROW BYCOL MAP ' +
		'REDUCE SCAN MAKEARRAY IMAGE ENCODEURL CEILING FLOOR AGGREGATE WEBSERVICE FILTERXML ' +
		'NORM.S.DIST T.DIST T.DIST.2T T.DIST.RT T.INV T.TEST F.TEST NEGBINOM.DIST CONFIDENCE.T ' +
		'COVARIANCE.S MODE.MULT RANK.AVG PERCENTILE.EXC QUARTILE.EXC PERCENTRANK.EXC CEILING.PRECISE ' +
		'FLOOR.PRECISE ISO.CEILING ERF.PRECISE NETWORKDAYS.INTL WORKDAY.INTL BETADIST HYPGEOMDIST ' +
		'LOGNORMDIST'
	).split(' '),
);

/** Functions whose ODFF form drops what they mean in Excel: the cell keeps its value instead. */
const NO_TWIN = new Set(['CEILING.MATH', 'FLOOR.MATH']);

/**
 * The ODFF name of an Excel function, or undefined when ODFF cannot say it. `args` is the number
 * of arguments in the call (`BETA.DIST` needs the optional bounds that ODFF writes out).
 */
export function odfFunctionName(
	upper: string,
	original: string,
	args: number,
): { name: string } | undefined {
	if (NO_TWIN.has(upper)) return undefined;
	if (upper === 'BETA.DIST' && args !== 4 && args !== 6) return undefined;
	const renamed = WRITE_RENAMES[upper];
	if (renamed !== undefined) return { name: renamed };
	return { name: MICROSOFT.has(upper) ? `COM.MICROSOFT.${upper}` : original };
}

const READ_RENAMES: Record<string, string> = {
	FORMULA: 'FORMULATEXT',
	CHISQDIST: 'CHISQ.DIST',
	CHISQINV: 'CHISQ.INV',
	FINV: 'F.INV',
	SKEWP: 'SKEW.P',
};

/** ODFF functions of LibreOffice that Excel also has, under another name. */
const LIBREOFFICE_TWINS: Record<string, string> = {
	'FORECAST.ETS.ADD': 'FORECAST.ETS',
	'FORECAST.ETS.CONFINT.ADD': 'FORECAST.ETS.CONFINT',
	'FORECAST.ETS.SEASONALITY.ADD': 'FORECAST.ETS.SEASONALITY',
	'FORECAST.ETS.STAT.ADD': 'FORECAST.ETS.STAT',
};

/**
 * The Excel name of the function `raw` (as written in the formula, with any vendor prefix) called
 * with `args` arguments, or undefined when Excel has no equivalent.
 */
export function excelFunctionName(raw: string, args: number): string | undefined {
	const upper = raw.toUpperCase();
	if (upper.startsWith('ORG.OPENOFFICE.')) return undefined;
	if (upper.startsWith('ORG.LIBREOFFICE.')) return LIBREOFFICE_TWINS[upper.slice(16)];
	if (upper.startsWith('COM.MICROSOFT.')) return raw.slice(14);
	if (upper.startsWith('LEGACY.')) return raw.slice(7);
	if (upper.startsWith('_XLFN.')) return raw.slice(6);
	if (upper === 'FDIST' && args === 4) return 'F.DIST';
	if (upper === 'BETADIST' && args === 6) return 'BETA.DIST';
	// ODFF's one-argument (or three-argument) CEILING and FLOOR are Excel's .MATH functions.
	if ((upper === 'CEILING' || upper === 'FLOOR') && (args === 1 || args === 3))
		return `${upper}.MATH`;
	return READ_RENAMES[upper] ?? raw;
}
