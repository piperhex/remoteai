import { boundingStart, type CellAddress, type CellRange } from '../address';
import { ICON_SETS } from '../conditional-icons';
import {
	TIME_PERIODS,
	type CfvoThreshold,
	type Color,
	type ConditionalRule,
	type Worksheet,
} from '../model';
import { dates, readValue } from './conditional-values';
import { openFormulaToExcel } from './formula-read';
import { NS, attr, is, kids } from './odf';
import { readTableRange, splitRanges } from './ranges';
import type { SheetContext } from './read-sheet';
import { rgb } from './styles-read';

const EXT = NS.calcext;
const value = (node: Element, key: string) => attr(node, EXT, key);
export const TYPES = {
	min: 'minimum',
	max: 'maximum',
	num: 'number',
	percent: 'percent',
	percentile: 'percentile',
	formula: 'formula',
};
const OMITTED = 'Some conditional formatting rules could not be imported.';

function readThreshold(node: Element): CfvoThreshold | undefined {
	const name = value(node, 'type');
	const type = (Object.keys(TYPES) as CfvoThreshold['type'][]).find((key) => TYPES[key] === name);
	if (!type) return undefined;
	const out: CfvoThreshold = { type };
	const op = value(node, 'operator');
	if (op && op !== 'greater' && op !== 'greater_equal') return undefined;
	if (op === 'greater' || (!op && value(node, 'greater_equal') === 'false')) out.gte = false;
	if (type === 'min' || type === 'max') return out;
	const raw = value(node, 'value')?.trim();
	if (!raw) return undefined;
	if (type === 'formula') {
		const formula = openFormulaToExcel(raw.replace(/^(?:of:)?=/, ''));
		if (!formula) return undefined;
		out.value = formula;
	} else {
		if (!Number.isFinite(Number(raw))) return undefined;
		out.value = raw;
	}
	return out;
}

function readRule(
	node: Element,
	anchor: CellAddress,
	priority: number,
	ctx: SheetContext,
): ConditionalRule | undefined {
	if (is(node, EXT, 'condition')) {
		const style = ctx.styles.differential(value(node, 'apply-style-name') ?? '');
		if (!style) return undefined;
		return readValue(
			value(node, 'value') ?? '',
			value(node, 'base-cell-address'),
			anchor,
			style,
			priority,
		);
	}
	if (is(node, EXT, 'date-is')) {
		const style = ctx.styles.differential(value(node, 'style') ?? '');
		const timePeriod = TIME_PERIODS.find((key) => dates[key] === value(node, 'date'));
		return style && timePeriod ? { type: 'timePeriod', timePeriod, style, priority } : undefined;
	}
	const scale = is(node, EXT, 'color-scale');
	const entries = kids(node);
	if (entries.length < 2 || entries.length > 5) return undefined;
	const thresholds: CfvoThreshold[] = [];
	const colors: Color[] = [];
	for (const entry of entries) {
		if (!is(entry, EXT, scale ? 'color-scale-entry' : 'formatting-entry')) return undefined;
		const threshold = readThreshold(entry);
		if (!threshold) return undefined;
		thresholds.push(threshold);
		if (scale) {
			const color = rgb(value(entry, 'color'));
			if (!color) return undefined;
			colors.push({ rgb: color });
		}
	}
	if (scale && colors.length <= 3) return { type: 'colorScale', thresholds, colors, priority };
	const visibility = value(node, 'show-value') === 'false' ? { showValue: false } : {};
	if (is(node, EXT, 'icon-set')) {
		const iconSet = value(node, 'icon-set-type');
		if (
			!iconSet ||
			!ICON_SETS.includes(iconSet) ||
			thresholds.length !== Number(iconSet[0]) ||
			value(node, 'custom') === 'true'
		)
			return undefined;
		return { type: 'iconSet', iconSet, thresholds, priority, ...visibility };
	}
	if (!is(node, EXT, 'data-bar') || thresholds.length !== 2) return undefined;
	const color = rgb(value(node, 'positive-color'));
	const minLength = Number(value(node, 'min-length') ?? 0);
	const maxLength = Number(value(node, 'max-length') ?? 100);
	if (
		!color ||
		!Number.isInteger(minLength) ||
		!Number.isInteger(maxLength) ||
		minLength < 0 ||
		maxLength > 100 ||
		minLength > maxLength
	)
		return undefined;
	if (
		value(node, 'negative-color') ||
		value(node, 'axis-color') ||
		value(node, 'axis-position') ||
		value(node, 'gradient') === 'false'
	)
		ctx.warn('Some data bar colors and settings were not imported.');
	return {
		type: 'dataBar',
		min: thresholds[0]!,
		max: thresholds[1]!,
		color: { rgb: color },
		minLength,
		maxLength,
		priority,
		...visibility,
	};
}

function targets(node: Element, sheet: Worksheet): CellRange[] | undefined {
	const addresses = splitRanges(value(node, 'target-range-address') ?? '');
	if (!addresses) return undefined;
	const ranges: CellRange[] = [];
	for (const address of addresses) {
		const target = readTableRange(address);
		if (!target || target.sheet !== sheet.name) return undefined;
		ranges.push(target.range);
	}
	return ranges;
}

export function readConditionalFormats(
	container: Element,
	sheet: Worksheet,
	ctx: SheetContext,
): void {
	let priority = 1;
	for (const format of sheet.conditionalFormats) priority += format.rules.length;
	for (const node of kids(container)) {
		const ranges = is(node, EXT, 'conditional-format') ? targets(node, sheet) : undefined;
		const anchor = ranges && boundingStart(ranges);
		if (!ranges || !anchor) {
			ctx.warn(OMITTED);
			continue;
		}
		const rules: ConditionalRule[] = [];
		for (const entry of kids(node)) {
			const rule = readRule(entry, anchor, priority, ctx);
			if (!rule) ctx.warn(OMITTED);
			else {
				rules.push(rule);
				priority++;
			}
		}
		if (rules.length) sheet.conditionalFormats.push({ ranges, rules });
	}
}

/** In ODF a table-cell style can choose another style using the first matching style:map.
 * Keep repeated cells as rectangles and anchor their expressions once for all occurrences. */
export function readStyleMaps(
	mapped: ReadonlyMap<string, CellRange[]>,
	sheet: Worksheet,
	ctx: SheetContext,
): void {
	let priority = 1;
	for (const [name, ranges] of mapped) {
		const anchor = boundingStart(ranges);
		if (!anchor) continue;
		const rules: ConditionalRule[] = [];
		for (const entry of ctx.styles.conditionalMaps(name)) {
			const target = attr(entry, NS.style, 'apply-style-name');
			const style = target && ctx.styles.differential(target);
			const source = attr(entry, NS.style, 'base-cell-address');
			const test = (attr(entry, NS.style, 'condition') ?? '')
				.trim()
				.replace(/^(?:of|oooc):=?\s*/i, '')
				.replace(/^cell-content\(\)\s*/i, '')
				.replace(/^cell-content-is-(?=(?:not-)?between\()/i, '')
				.replace(/^is-true-formula\(/i, 'formula-is(');
			const rule = style && readValue(test, source, anchor, style, priority);
			if (!rule) {
				ctx.warn(OMITTED);
				continue;
			}
			rule.stopIfTrue = true;
			rules.push(rule);
			priority++;
		}
		if (rules.length) sheet.conditionalFormats.push({ ranges, rules });
	}
}
