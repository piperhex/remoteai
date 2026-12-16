import { boundingStart, formatAddress, type CellAddress } from '../address';
import { dataBarLengths } from '../conditional-extensions';
import { ICON_SETS } from '../conditional-icons';
import type { CfvoThreshold, ConditionalRule, Worksheet } from '../model';
import { TYPES } from './conditional';
import { dates, writeValue } from './conditional-values';
import { excelToOpenFormula, sheetRef } from './formula-write';
import { esc } from './odf';
import { tableRange } from './ranges';
import { colorHex } from './styles-write';
import type { SheetWriteContext } from './write-sheet';

const UNSAVED = 'Some conditional formatting rules could not be saved in .ods.';

function entryXml(threshold: CfvoThreshold, color?: string): string | undefined {
	const { type, value } = threshold;
	let raw = '0';
	if (type !== 'min' && type !== 'max') {
		if (!value) return undefined;
		if (type === 'formula') {
			const result = excelToOpenFormula(value);
			if (!result) return undefined;
			raw = result;
		} else {
			if (!Number.isFinite(Number(value))) return undefined;
			raw = value;
		}
	}
	const name = color ? 'color-scale-entry' : 'formatting-entry';
	const extra = color ? ` calcext:color="${color}"` : '';
	const comparison = threshold.gte === false ? ' calcext:greater_equal="false"' : '';
	return `<calcext:${name} calcext:type="${TYPES[type]}" calcext:value="${esc(raw)}"${extra}${comparison}/>`;
}

function ruleXml(
	rule: ConditionalRule,
	sheet: Worksheet,
	anchor: CellAddress,
	ctx: SheetWriteContext,
): string | undefined {
	if (rule.stopIfTrue)
		ctx.loss.add('Stop If True is not preserved in .ods conditional formatting.');
	if ('style' in rule) {
		const name = ctx.styles.differential(rule.style, ctx.loss);
		if (rule.type === 'timePeriod')
			return `<calcext:date-is calcext:style="${name}" calcext:date="${dates[rule.timePeriod]}"/>`;
		const condition = writeValue(rule, anchor);
		if (!condition) return undefined;
		const base = sheetRef(sheet.name) + formatAddress(anchor);
		return `<calcext:condition calcext:apply-style-name="${name}" calcext:value="${esc(condition)}" calcext:base-cell-address="${esc(base)}"/>`;
	}
	const thresholds = rule.type === 'dataBar' ? [rule.min, rule.max] : rule.thresholds;
	let children = '';
	for (const [index, threshold] of thresholds.entries()) {
		const color =
			rule.type === 'colorScale' ? colorHex(ctx.workbook, rule.colors[index]) : undefined;
		if (rule.type === 'colorScale' && !color) return undefined;
		const child = entryXml(threshold, color);
		if (!child) return undefined;
		children += child;
	}
	if (rule.type === 'colorScale') return `<calcext:color-scale>${children}</calcext:color-scale>`;
	const show = rule.showValue === false ? ' calcext:show-value="false"' : '';
	if (rule.type === 'iconSet') {
		if (!ICON_SETS.includes(rule.iconSet) || rule.reverse) return undefined;
		return `<calcext:icon-set calcext:icon-set-type="${rule.iconSet}"${show}>${children}</calcext:icon-set>`;
	}
	const color = colorHex(ctx.workbook, rule.color);
	if (!color) return undefined;
	if (rule.extensionXml) ctx.loss.add('Some advanced data bar settings are not saved in .ods.');
	const { minLength, maxLength } = dataBarLengths(rule);
	return `<calcext:data-bar calcext:positive-color="${color}" calcext:min-length="${minLength}" calcext:max-length="${maxLength}"${show}>${children}</calcext:data-bar>`;
}

export function conditionalXml(sheet: Worksheet, ctx: SheetWriteContext): string {
	let content = '';
	const groups = sheet.conditionalFormats.map(({ ranges, rules }) => ({
		ranges,
		rules: [...rules].sort((a, b) => a.priority - b.priority),
	}));
	groups.sort((a, b) => (a.rules[0]?.priority ?? 0) - (b.rules[0]?.priority ?? 0));
	let previous = 0;
	for (const { ranges, rules } of groups) {
		const anchor = boundingStart(ranges);
		if (!anchor) continue;
		let body = '';
		for (const rule of rules) {
			const xml = ruleXml(rule, sheet, anchor, ctx);
			if (!xml) ctx.loss.add(UNSAVED);
			else {
				if (previous > rule.priority)
					ctx.loss.add('Overlapping conditional rules may change order in .ods.');
				previous = rule.priority;
				body += xml;
			}
		}
		if (!body) continue;
		const target = ranges.map((range) => tableRange(sheet.name, range)).join(' ');
		content += `<calcext:conditional-format calcext:target-range-address="${esc(target)}">${body}</calcext:conditional-format>`;
	}
	return content ? `<calcext:conditional-formats>${content}</calcext:conditional-formats>` : '';
}
