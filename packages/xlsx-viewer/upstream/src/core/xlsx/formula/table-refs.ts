// Rewriting structured (table) references when a table is renamed.
import { safeTokens } from './ref-text';
import { escapeStructuredColumn, parseStructured } from './structured';
import { joinTokens } from './tokenizer';

/**
 * Renames table `oldName` (case-insensitive) to `newName` in structured references
 * (`Old[Col]`, `Old[[#Totals],[Col]]`) and bare table names (`=SUM(Old)`). Sheet-qualified
 * names and text inside strings are left alone. Unparsable formulas are returned unchanged.
 */
export function renameTableInFormula(formula: string, oldName: string, newName: string): string {
	const tokens = safeTokens(formula);
	if (!tokens) return formula;
	const lower = oldName.toLowerCase();
	let changed = false;
	for (const token of tokens) {
		if (typeof token.value !== 'string' || token.value.toLowerCase() !== lower) continue;
		if (token.kind === 'structured' && token.text.startsWith(token.value)) {
			token.text = newName + token.text.slice(token.value.length);
			changed = true;
		} else if (token.kind === 'name' && !token.prefix && token.text === token.value) {
			token.text = newName;
			changed = true;
		}
	}
	return changed ? joinTokens(tokens) : formula;
}

/** Renames a column, including unqualified references when the formula is inside its table. */
export function renameTableColumnInFormula(
	formula: string,
	tableName: string | { name: string; displayName: string },
	oldName: string,
	newName: string,
	insideTable = false,
): string {
	return renameTableColumnsInFormula(
		formula,
		tableName,
		new Map([[oldName.toLowerCase(), newName]]),
		insideTable,
	);
}

/** Rename by original name in one pass so swaps never collapse two columns into one. */
export function renameTableColumnsInFormula(
	formula: string,
	tableName: string | { name: string; displayName: string },
	replacements: ReadonlyMap<string, string>,
	insideTable = false,
): string {
	if (!formula.includes('[')) return formula;
	const tokens = safeTokens(formula);
	if (!tokens) return formula;
	const names =
		typeof tableName === 'string' ? [tableName] : [tableName.name, tableName.displayName];
	let changed = false;
	for (const [index, token] of tokens.entries()) {
		if (token.kind !== 'structured' || token.prefix) continue;
		// External table references are tokenized as a prefixed name followed by bare brackets.
		if (token.value === '' && tokens[index - 1]?.prefix) continue;
		if (
			token.value === ''
				? !insideTable
				: !names.some((name) => name.toLowerCase() === String(token.value).toLowerCase())
		)
			continue;
		// Match the innermost column brackets, preserving item selectors and range punctuation.
		const next = token.text.replace(
			/\[(@?)((?:[^[\]']|'[\s\S])*)\]/g,
			(original, at: string, name: string) => {
				if (name.startsWith('#')) return original;
				const replacement = replacements.get(name.replace(/'(.)/g, '$1').toLowerCase());
				return replacement === undefined
					? original
					: `[${at}${escapeStructuredColumn(replacement)}]`;
			},
		);
		if (next !== token.text) {
			token.text = next;
			changed = true;
		}
	}
	return changed ? joinTokens(tokens) : formula;
}

/** A table removed altogether, or a contiguous run of its columns about to disappear. */
export interface TableDeletion {
	readonly whole: boolean;
	readonly columns: readonly string[];
	readonly positions: ReadonlyMap<string, number>;
	readonly first: number;
	readonly last: number;
}

/** Keep range endpoints on the nearest surviving column. A deleted single
 * column becomes #REF! so reusing its name cannot silently revive the link. */
function afterDeletion(text: string, table: string, deletion: TableDeletion): string {
	if (deletion.whole) return '#REF!';
	const ref = parseStructured(text, table);
	if (ref.column === undefined) return text;
	const { positions, first, last, columns } = deletion;
	const a = positions.get(ref.column.toLowerCase());
	const b = positions.get((ref.column2 ?? ref.column).toLowerCase());
	if (a === undefined || b === undefined) return text;
	const gone = (i: number) => i >= first && i <= last;
	if (gone(a) && gone(b)) return '#REF!';
	if (!gone(a) && !gone(b)) return text;
	const replace = gone(a) ? a : b;
	const keep = gone(a) ? b : a;
	const name = columns[keep < first ? first - 1 : last + 1];
	if (name === undefined) return '#REF!';
	return text.replace(/\[((?:[^[\]']|'[\s\S])*)\]/g, (raw, label: string) => {
		if (
			label.startsWith('#') ||
			positions.get(label.replace(/'(.)/g, '$1').toLowerCase()) !== replace
		)
			return raw;
		return `[${escapeStructuredColumn(name)}]`;
	});
}

export function deleteTableReferences(
	formula: string,
	deletions: ReadonlyMap<string, TableDeletion>,
	inside?: TableDeletion,
): string {
	const tokens = safeTokens(formula);
	if (!tokens) return formula;
	let changed = false;
	for (const [i, token] of tokens.entries()) {
		if (
			token.prefix ||
			typeof token.value !== 'string' ||
			(token.kind !== 'structured' && token.kind !== 'name')
		)
			continue;
		const name = token.value;
		if (!name && tokens[i - 1]?.prefix) continue;
		const target = name ? deletions.get(name.toLowerCase()) : inside;
		if (!target || (token.kind === 'name' && !target.whole)) continue;
		const next = afterDeletion(token.text, name, target);
		if (next === token.text) continue;
		token.text = next;
		changed = true;
	}
	return changed ? joinTokens(tokens) : formula;
}
