// The function table (`Ftab`, [MS-XLSB] 2.5.97.10). Ids 0-368 are the BIFF8 table, shared with the
// .xls reader of `@christophervr/ole2`; BIFF12 numbers the Analysis ToolPak, cube and Excel 2007
// functions as well (369-484). Later functions are stored as calls to `_xlfn.` names (id 255).
import { XLS_FUNCTIONS } from '@christophervr/ole2/legacy-excel-workbook-functions';

/**
 * The BIFF12 additions: `name arity`, the arity -1 for functions that only appear with an argument
 * count of their own (`PtgFuncVar`).
 */
const EXTENDED = `THAIDAYOFWEEK 1|THAIDIGIT 1|THAIMONTHOFYEAR 1|THAINUMSOUND 1|THAINUMSTRING 1|THAISTRINGLENGTH 1|ISTHAIDIGIT 1|ROUNDBAHTDOWN 1|ROUNDBAHTUP 1|THAIYEAR 1|RTD -1|CUBEVALUE -1|CUBEMEMBER -1|CUBEMEMBERPROPERTY 3|CUBERANKEDMEMBER -1|HEX2BIN -1|HEX2DEC 1|HEX2OCT -1|DEC2BIN -1|DEC2HEX -1|DEC2OCT -1|OCT2BIN -1|OCT2HEX -1|OCT2DEC 1|BIN2DEC 1|BIN2OCT -1|BIN2HEX -1|IMSUB 2|IMDIV 2|IMPOWER 2|IMABS 1|IMSQRT 1|IMLN 1|IMLOG2 1|IMLOG10 1|IMSIN 1|IMCOS 1|IMEXP 1|IMARGUMENT 1|IMCONJUGATE 1|IMAGINARY 1|IMREAL 1|COMPLEX -1|IMSUM -1|IMPRODUCT -1|SERIESSUM 4|FACTDOUBLE 1|SQRTPI 1|QUOTIENT 2|DELTA -1|GESTEP -1|ISEVEN 1|ISODD 1|MROUND 2|ERF -1|ERFC 1|BESSELJ 2|BESSELK 2|BESSELY 2|BESSELI 2|XIRR -1|XNPV 3|PRICEMAT -1|YIELDMAT -1|INTRATE -1|RECEIVED -1|DISC -1|PRICEDISC -1|YIELDDISC -1|TBILLEQ 3|TBILLPRICE 3|TBILLYIELD 3|PRICE -1|YIELD -1|DOLLARDE 2|DOLLARFR 2|NOMINAL 2|EFFECT 2|CUMPRINC 6|CUMIPMT 6|EDATE 2|EOMONTH 2|YEARFRAC -1|COUPDAYBS -1|COUPDAYS -1|COUPDAYSNC -1|COUPNCD -1|COUPNUM -1|COUPPCD -1|DURATION -1|MDURATION -1|ODDLPRICE -1|ODDLYIELD -1|ODDFPRICE -1|ODDFYIELD -1|RANDBETWEEN 2|WEEKNUM -1|AMORDEGRC -1|AMORLINC -1|CONVERT 3|ACCRINT -1|ACCRINTM -1|WORKDAY -1|NETWORKDAYS -1|GCD -1|MULTINOMIAL -1|LCM -1|FVSCHEDULE 2|CUBEKPIMEMBER -1|CUBESET -1|CUBESETCOUNT 1|IFERROR 2|COUNTIFS -1|SUMIFS -1|AVERAGEIF -1|AVERAGEIFS -1`;

const FIRST_EXTENDED = 369;

let extended: Map<number, { name: string; argc: number }> | undefined;

/** The function with a BIFF12 id: its name and fixed argument count (-1: variable). */
export function functionInfo(id: number): { name: string; argc: number } | undefined {
	if (id < FIRST_EXTENDED) return XLS_FUNCTIONS.get(id);
	extended ??= new Map(
		EXTENDED.split('|').map((entry, index) => {
			const [name = '', argc = '-1'] = entry.split(' ');
			return [FIRST_EXTENDED + index, { name, argc: Number(argc) }];
		}),
	);
	return extended.get(id);
}

/** The id of a call whose function name comes from its first operand (`_xlfn.` names, add-ins). */
export const USER_FUNCTION = 255;
