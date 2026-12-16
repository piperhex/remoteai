import { effectiveStyleId } from '../../layout/cell-view';
import type { Workbook } from '../../model';
import { builtinFormatId } from '../../numfmt/builtins';
import { compileFormat } from '../../numfmt/compile';
import type { DatePart, Token } from '../../numfmt/types';
import { styleAt } from '../../styles';
import { splitSections } from '../../../text/number-format/tokenizer';

export type CellFormatInfo = 'format' | 'color' | 'parentheses';

function dateCode(tokens: readonly Token[]): string {
	const parts: DatePart[] = tokens.flatMap((token) => (token.t === 'date' ? [token.part] : []));
	const [first, second, third] = parts;
	const isMonth = (part?: DatePart) =>
		part === 'm' || part === 'mm' || part === 'mmm' || part === 'mmmm' || part === 'mmmmm';
	const isDay = (part?: DatePart) => part === 'd' || part === 'dd';
	const isYear = (part?: DatePart) => part === 'y' || part === 'yyyy';
	if (isDay(first) && isMonth(second)) return isYear(third) ? 'D1' : 'D2';
	if (isMonth(first) && isDay(second)) return isYear(third) ? 'D4' : 'D5';
	if (isMonth(first) && isYear(second)) return 'D3';
	if ((first === 'h' || first === 'hh') && (second === 'min' || second === 'mmin')) {
		const ampm = tokens.some((token) => token.t === 'ampm');
		const seconds = third === 's' || third === 'ss';
		return ampm ? (seconds ? 'D6' : 'D7') : seconds ? 'D8' : 'D9';
	}
	return 'G';
}

/** Detect Excel metadata punctuation, excluding quoted and spacing/fill text. */
function syntaxFlags(code: string) {
	let currency = false;
	let parentheses = false;
	let quoted = false;
	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		if (ch === '"') {
			quoted = !quoted;
			continue;
		}
		if (quoted) continue;
		if (ch === '\\' || ch === '_' || ch === '*') {
			// Excel escapes visible parentheses in its persisted format codes.
			if (ch === '\\' && code[i + 1] === '(') parentheses = true;
			i++;
			continue;
		}
		if (ch === '[') {
			const close = code.indexOf(']', i + 1);
			if (close < 0) break;
			i = close;
			continue;
		}
		if (ch === '$') currency = true;
		if (ch === '(') parentheses = true;
	}
	return { currency, parentheses };
}

/** Inspect Excel's number format metadata, not the currently displayed number or its text. */
export function cellFormatInfo(
	workbook: Workbook,
	sheetIndex: number,
	row: number,
	col: number,
	info: CellFormatInfo,
): number | string {
	const sheet = workbook.sheets[sheetIndex];
	const format = sheet ? styleAt(workbook, effectiveStyleId(sheet, row, col)).numFmt : 'General';
	const [positive, negative] = compileFormat(format).numeric;
	const colored = negative?.color !== undefined;
	if (info === 'color') return colored ? 1 : 0;
	const flags = syntaxFlags(splitSections(format)[0] ?? '');
	if (info === 'parentheses') return flags.parentheses ? 1 : 0;
	let kind = 'G';
	if (positive?.kind === 'date') kind = dateCode(positive.tokens);
	else if (positive?.number) {
		const builtin = builtinFormatId(format);
		const currency = flags.currency || (builtin !== undefined && builtin >= 5 && builtin <= 8);
		const { exponent, fracDigits, grouping } = positive.number;
		const percent = positive.tokens.some((token) => token.t === 'percent');
		const family = currency ? 'C' : percent ? 'P' : exponent ? 'S' : grouping ? ',' : 'F';
		kind = family + fracDigits.length;
	}
	return kind + (colored ? '-' : '') + (flags.parentheses ? '()' : '');
}
