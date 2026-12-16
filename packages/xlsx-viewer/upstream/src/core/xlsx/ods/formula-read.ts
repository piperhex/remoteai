// OpenFormula (`of:=...`) to Excel formula text. Handles the references, separators, inline arrays
// and the function name prefixes Excel and LibreOffice write; a formula it cannot read returns
// undefined so the caller keeps the cached value.
import { quoteSheetName } from '../address';
import { excelFunctionName } from './function-names';

interface Part {
	sheet?: string;
	ref: string;
}

/** Splits `a:b` at the colon outside quotes. */
function splitRange(text: string): string[] {
	const parts: string[] = [];
	let quoted = false;
	let from = 0;
	for (let i = 0; i < text.length; i++) {
		if (text[i] === "'") quoted = !quoted;
		else if (text[i] === ':' && !quoted) {
			parts.push(text.slice(from, i));
			from = i + 1;
		}
	}
	parts.push(text.slice(from));
	return parts;
}

function readPart(raw: string): Part | undefined {
	let s = raw.startsWith('$') && !raw.startsWith('$.') ? raw.slice(1) : raw;
	if (s.startsWith('$.')) s = s.slice(1);
	let sheet: string | undefined;
	if (s.startsWith("'")) {
		let i = 1;
		let name = '';
		for (; i < s.length; i++) {
			if (s[i] === "'") {
				if (s[i + 1] === "'") {
					name += "'";
					i++;
					continue;
				}
				break;
			}
			name += s[i];
		}
		sheet = name;
		s = s.slice(i + 1);
	} else if (!s.startsWith('.')) {
		const dot = s.indexOf('.');
		if (dot <= 0) return undefined;
		sheet = s.slice(0, dot);
		s = s.slice(dot);
	}
	if (!s.startsWith('.')) return undefined;
	const ref = s.slice(1);
	if (!/^(?:\$?[A-Za-z]{1,3}\$?\d{1,7}|\$?[A-Za-z]{1,3}|\$?\d{1,7}|#REF!)$/.test(ref))
		return undefined;
	return sheet === undefined ? { ref } : { sheet, ref };
}

/** `[.A1:.B2]` and `[Sheet.A1]` bodies as an Excel reference. */
function convertReference(body: string): string | undefined {
	const parts = splitRange(body).map(readPart);
	if (parts.some((p) => !p) || parts.length > 2) return undefined;
	const [a, b] = parts as Part[];
	if (!a) return undefined;
	if (a.ref === '#REF!' || b?.ref === '#REF!') return '#REF!';
	const prefix = (sheet: string | undefined) =>
		sheet === undefined ? '' : `${quoteSheetName(sheet)}!`;
	if (!b) return prefix(a.sheet) + a.ref;
	if (b.sheet !== undefined && b.sheet !== a.sheet && a.sheet !== undefined) {
		// A 3-D reference: `Sheet1:Sheet3!A1`, quoted as a whole when either name needs it.
		const [qa, qb] = [quoteSheetName(a.sheet), quoteSheetName(b.sheet)];
		const span =
			qa.startsWith("'") || qb.startsWith("'")
				? `'${`${a.sheet}:${b.sheet}`.replace(/'/g, "''")}'`
				: `${qa}:${qb}`;
		return `${span}!${a.ref}:${b.ref}`;
	}
	return `${prefix(a.sheet)}${a.ref}:${b.ref}`;
}

/** Index of the `]` closing the reference opened at `at`, skipping quoted sheet names. */
function closeBracket(source: string, at: number): number {
	let quoted = false;
	for (let i = at + 1; i < source.length; i++) {
		const ch = source[i];
		if (ch === "'") quoted = !quoted;
		else if (ch === ']' && !quoted) return i;
	}
	return -1;
}

/** The number of arguments of the call whose `(` is at `open`. */
function argumentCount(source: string, open: number): number {
	let depth = 0;
	let braces = 0;
	let count = 0;
	let any = false;
	for (let i = open; i < source.length; i++) {
		const ch = source[i] as string;
		if (ch === '"') {
			const end = source.indexOf('"', i + 1);
			i = end < 0 ? source.length : end;
			// A doubled quote continues the string.
			while (source[i + 1] === '"') {
				const next = source.indexOf('"', i + 2);
				i = next < 0 ? source.length : next;
			}
			any = true;
		} else if (ch === '[') {
			const end = closeBracket(source, i);
			i = end < 0 ? source.length : end;
			any = true;
		} else if (ch === '(') {
			if (depth++ > 0) any = true;
		} else if (ch === ')') {
			if (--depth === 0) return any ? count + 1 : 0;
		} else if (ch === '{') braces++;
		else if (ch === '}') braces--;
		else if (ch === ';' && depth === 1 && braces === 0) count++;
		else if (depth >= 1 && ch !== ' ') any = true;
	}
	return count + 1;
}

/** The Excel formula (without `=`) of an OpenFormula expression (without `of:=`), or undefined. */
export function openFormulaToExcel(source: string): string | undefined {
	let out = '';
	let array = 0;
	let i = 0;
	while (i < source.length) {
		const ch = source[i] as string;
		if (ch === '"') {
			let j = i + 1;
			for (;;) {
				const q = source.indexOf('"', j);
				if (q < 0) return undefined;
				if (source[q + 1] === '"') j = q + 2;
				else {
					j = q + 1;
					break;
				}
			}
			out += source.slice(i, j);
			i = j;
		} else if (ch === '[') {
			const end = closeBracket(source, i);
			if (end < 0) return undefined;
			const ref = convertReference(source.slice(i + 1, end));
			if (ref === undefined) return undefined;
			out += ref;
			i = end + 1;
		} else if (ch === '$' && source[i + 1] === '$') {
			i += 2;
		} else if (ch === '#') {
			const m = /^#(?:NULL!|DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A)/.exec(source.slice(i));
			if (!m) return undefined;
			out += m[0];
			i += m[0].length;
		} else if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
			const m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(source.slice(i)) as RegExpExecArray;
			out += m[0];
			i += m[0].length;
		} else if (/[A-Za-z_¡-￿]/.test(ch)) {
			const m = /^[A-Za-z_¡-￿][A-Za-z0-9_.¡-￿]*/.exec(source.slice(i)) as RegExpExecArray;
			let name = m[0];
			i += name.length;
			if (source[i] === '(') {
				const excel = excelFunctionName(name, argumentCount(source, i));
				if (excel === undefined) return undefined;
				name = excel;
			}
			out += name.replace(/^_xlpm\./, '');
		} else if (ch === ';') {
			out += ',';
			i++;
		} else if (ch === '|' && array) {
			out += ';';
			i++;
		} else if (ch === '!') {
			out += ' ';
			i++;
		} else if (ch === '~') {
			out += ',';
			i++;
		} else {
			if (ch === '{') array++;
			else if (ch === '}') array = Math.max(0, array - 1);
			out += ch;
			i++;
		}
	}
	return out;
}
