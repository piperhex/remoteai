import { formatAddress, parseRange, type CellRange } from '../address';
import { tokenize } from '../formula/tokenizer';
import { openFormulaToExcel } from './formula-read';
import { sheetRef } from './formula-write';

export function tableRange(sheet: string, range: CellRange): string {
	const prefix = sheetRef(sheet);
	return `${prefix}${formatAddress(range.start)}:${prefix}${formatAddress(range.end)}`;
}

/** A table address can omit the repeated sheet and separator at the far end. */
function addressFormula(raw: string) {
	const address = raw.trim().replace(/:(\$?[A-Za-z]{1,3}\$?\d{1,7})$/, ':.$1');
	return openFormulaToExcel(`[${address}]`);
}

export function readTableRange(raw: string): { sheet: string; range: CellRange } | undefined {
	const formula = addressFormula(raw);
	if (!formula) return undefined;
	try {
		const [token, extra] = tokenize(formula);
		if (!token?.prefix || extra || token.kind !== 'ref' || token.prefix.book || token.prefix.sheet2)
			return undefined;
		const range = parseRange(token.text.slice(token.prefix.text.length));
		return range && { sheet: token.prefix.sheet, range };
	} catch {
		return undefined;
	}
}

/** Spaces separate ranges except within a quoted sheet name. */
export function splitRanges(raw: string): string[] | undefined {
	const out: string[] = [];
	let quoted = false;
	let start = 0;
	for (let i = 0; i <= raw.length; i++) {
		if (raw[i] === "'") quoted = !quoted;
		if (quoted || (i < raw.length && !/\s/.test(raw.charAt(i)))) continue;
		if (i > start) out.push(raw.slice(start, i));
		start = i + 1;
	}
	return !quoted && out.length ? out : undefined;
}

export function rangeAddress(raw: string): string | undefined {
	const ranges = splitRanges(raw);
	if (!ranges) return undefined;
	const expressions = ranges.map(addressFormula);
	return expressions.includes(undefined) ? undefined : expressions.join(',');
}
