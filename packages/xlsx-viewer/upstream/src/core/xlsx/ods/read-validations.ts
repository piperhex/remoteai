import { boundingStart, parseAddress, type CellAddress, type CellRange } from '../address';
import { translateFormula } from '../formula/transform';
import type { DataValidation } from '../model';
import { NS, attr, child, is, kids } from './odf';
import { cellText } from './read-cell';
import { readCondition } from './validation-condition';

interface Definition {
	rule: DataValidation;
	base?: CellAddress;
}

export function readValidations(spreadsheet: Element, warn: (message: string) => void) {
	const definitions = new Map<string, Definition>();
	for (const el of kids(child(spreadsheet, NS.table, 'content-validations'))) {
		if (!is(el, NS.table, 'content-validation')) continue;
		const name = attr(el, NS.table, 'name');
		const rule = readCondition(attr(el, NS.table, 'condition') ?? '');
		if (!name || !rule || definitions.has(name)) {
			warn('Some data validation rules could not be imported.');
			continue;
		}
		const address = attr(el, NS.table, 'base-cell-address');
		const base = address && parseAddress(address.slice(address.lastIndexOf('.') + 1));
		if (address && !base) {
			warn('Some data validation rules had an invalid base address and were skipped.');
			continue;
		}
		if (attr(el, NS.table, 'allow-empty-cell') !== 'false') rule.allowBlank = true;
		if (rule.type === 'list') {
			const display = attr(el, NS.table, 'display-list');
			rule.showDropDown = display === 'unsorted' || display === 'sort-ascending';
			if (display === 'sort-ascending') warn('Validation choices keep their source order.');
		}
		const prompt = child(el, NS.table, 'help-message');
		if (prompt) {
			const title = attr(prompt, NS.table, 'title');
			if (title !== undefined) rule.promptTitle = title;
			rule.prompt = cellText(prompt).text;
			if (attr(prompt, NS.table, 'display') !== 'false') rule.showInputMessage = true;
		}
		const error = child(el, NS.table, 'error-message');
		if (error) {
			const title = attr(error, NS.table, 'title');
			if (title !== undefined) rule.errorTitle = title;
			rule.error = cellText(error).text;
			if (attr(error, NS.table, 'display') !== 'false') rule.showErrorMessage = true;
			const style = attr(error, NS.table, 'message-type');
			if (style === 'stop' || style === 'warning' || style === 'information')
				rule.errorStyle = style;
		}
		if (child(el, NS.table, 'error-macro')) warn('Validation error macros were not imported.');
		definitions.set(name, base ? { rule, base } : { rule });
	}
	return (references: Map<string, CellRange[]>): DataValidation[] => {
		const rules: DataValidation[] = [];
		for (const [name, ranges] of references) {
			const definition = definitions.get(name);
			const at = boundingStart(ranges);
			if (!definition || !at) {
				warn('Some data validation rules could not be imported.');
				continue;
			}
			const { base } = definition;
			const rule = { ...definition.rule, ranges };
			if (base) {
				for (const key of ['formula1', 'formula2'] as const) {
					const formula = rule[key];
					if (formula) rule[key] = translateFormula(formula, at.row - base.row, at.col - base.col);
				}
			}
			rules.push(rule);
		}
		return rules;
	};
}

// One physical XML cell can designate a full column. Retain that rectangle without
// allocating a cell per row. Adjacent equal runs often come from individually styled cells.
export function addRunRange(map: Map<string, CellRange[]>, name: string, range: CellRange) {
	let ranges = map.get(name);
	if (!ranges) map.set(name, (ranges = []));
	const last = ranges[ranges.length - 1];
	if (
		last &&
		last.start.row === range.start.row &&
		last.end.row === range.end.row &&
		last.end.col + 1 === range.start.col
	)
		last.end.col = range.end.col;
	else if (
		last &&
		last.start.col === range.start.col &&
		last.end.col === range.end.col &&
		last.end.row + 1 === range.start.row
	)
		last.end.row = range.end.row;
	else ranges.push(range);
}

export { addRunRange as addValidationRange };
