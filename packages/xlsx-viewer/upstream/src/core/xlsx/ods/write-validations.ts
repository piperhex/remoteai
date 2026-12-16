import { boundingStart, formatAddress, type CellRange } from '../address';
import type { DataValidation, Worksheet } from '../model';
import { sheetRef } from './formula-write';
import { esc } from './odf';
import { writeCondition } from './validation-condition';
import { paragraphs } from './write-text';
import type { SheetWriteContext } from './write-sheet';

function messages(rule: DataValidation): string {
	let xml = '';
	if (rule.showInputMessage || rule.prompt !== undefined || rule.promptTitle !== undefined) {
		xml += `<table:help-message table:display="${!!rule.showInputMessage}" table:title="${esc(rule.promptTitle ?? '')}">${paragraphs(rule.prompt ?? '')}</table:help-message>`;
	}
	if (
		rule.showErrorMessage ||
		rule.error !== undefined ||
		rule.errorTitle !== undefined ||
		rule.errorStyle
	) {
		xml += `<table:error-message table:display="${!!rule.showErrorMessage}" table:message-type="${rule.errorStyle ?? 'stop'}" table:title="${esc(rule.errorTitle ?? '')}">${paragraphs(rule.error ?? '')}</table:error-message>`;
	}
	return xml;
}

interface Span {
	range: CellRange;
	name: string;
	priority: number;
}

// Walk row boundaries instead of expanding validation ranges into the sheet's sparse cell map.
// Between two boundaries every otherwise empty row can use one number-rows-repeated.
export function validationRows(sheet: Worksheet, ctx: SheetWriteContext) {
	const events = new Map<number, Span[]>();
	let lastCol = -1;
	let endRow = 0;
	const event = (row: number, span: Span) => {
		let list = events.get(row);
		if (!list) events.set(row, (list = []));
		list.push(span);
	};
	for (const rule of sheet.dataValidations) {
		const anchor = boundingStart(rule.ranges);
		const condition = writeCondition(rule);
		if (!anchor || condition === undefined) {
			ctx.loss.add(
				sheet.dataValidations.length === 1
					? 'Data validation is not saved in .ods.'
					: 'Some data validation rules were not saved in .ods.',
			);
			continue;
		}
		const priority = ctx.validations.length;
		const name = `val${priority + 1}`;
		const base = esc(sheetRef(sheet.name) + formatAddress(anchor));
		const display = rule.type === 'list' && rule.showDropDown !== false ? 'unsorted' : 'none';
		const test = condition ? ` table:condition="${esc(condition)}"` : '';
		ctx.validations.push(
			`<table:content-validation table:name="${name}" table:base-cell-address="${base}" table:allow-empty-cell="${!!rule.allowBlank}" table:display-list="${display}"${test}>${messages(rule)}</table:content-validation>`,
		);
		for (const range of rule.ranges) {
			const span = { range, name, priority };
			event(range.start.row, span);
			event(range.end.row + 1, span);
			lastCol = Math.max(lastCol, range.end.col);
			endRow = Math.max(endRow, range.end.row + 1);
		}
	}
	const active = new Set<Span>();
	let columns: Span[] = [];
	return {
		lastCol,
		*rows(explicit: ReadonlySet<number>) {
			const edges = new Set([0, ...events.keys()]);
			for (const row of explicit) {
				edges.add(row);
				edges.add(row + 1);
			}
			if (!explicit.size && !endRow) edges.add(1);
			const ordered = [...edges].sort((a, b) => a - b);
			for (const [i, row] of ordered.entries()) {
				const next = ordered[i + 1];
				if (next === undefined) break;
				const changes = events.get(row);
				if (changes) {
					for (const span of changes) {
						if (span.range.start.row === row) active.add(span);
						else active.delete(span);
					}
					columns = [...active].sort((a, b) => a.range.start.col - b.range.start.col);
				}
				yield { row, count: next - row, columns };
			}
		},
	};
}

/** Include empty validated cells, splitting runs at occupied cells and changes of rule. */
export function* rowCells(cells: ReadonlySet<number>, spans: readonly Span[], loss: Set<string>) {
	const edges = new Set([0]);
	for (const col of cells) {
		edges.add(col);
		edges.add(col + 1);
	}
	for (const { range } of spans) {
		edges.add(range.start.col);
		edges.add(range.end.col + 1);
	}
	if (edges.size === 1) edges.add(1);
	const ordered = [...edges].sort((a, b) => a - b);
	let index = 0;
	let active: Span[] = [];
	for (const [i, col] of ordered.entries()) {
		const next = ordered[i + 1];
		if (next === undefined) break;
		active = active.filter((s) => s.range.end.col >= col);
		while (spans[index]?.range.start.col === col) active.push(spans[index++]!);
		let winner = active[0];
		for (const span of active) {
			if (winner && span.name !== winner.name)
				loss.add('Overlapping validation rules use the first rule in .ods.');
			if (!winner || span.priority < winner.priority) winner = span;
		}
		const validation = winner ? ` table:content-validation-name="${winner.name}"` : '';
		yield { col, count: next - col, validation };
	}
}
