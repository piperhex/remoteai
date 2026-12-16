import { boundingStart, type CellAddress } from '../address';
import type {
	CfvoThreshold,
	Color,
	ConditionalFormat,
	ConditionalRule,
	DifferentialStyle,
} from '../model';
import { stripFuturePrefixes } from '../read/formula-text';
import { COMPARISON_OPERATORS } from './data-validation';
import { decodeFormula, type FormulaContext } from './formula';
import { RT } from './ids';
import { Cursor, onGrid, XlsbError, type XlsbRecord } from './records';
import { toRange } from './sheet-props';
import { toColor } from './style-values';

import { ICON_SETS } from '../conditional-icons';

const PERIODS = [
	'today',
	'tomorrow',
	'yesterday',
	'last7Days',
	'lastMonth',
	'nextMonth',
	'thisWeek',
	'nextWeek',
	'lastWeek',
	'thisMonth',
] as const;
const TEXT = ['containsText', 'notContainsText', 'beginsWith', 'endsWith'] as const;
const SIMPLE = [
	'containsBlanks',
	'notContainsBlanks',
	'containsErrors',
	'notContainsErrors',
] as const;

interface Context {
	formulas: FormulaContext;
	dxfs?: readonly (DifferentialStyle | undefined)[];
	part: string;
}

/** CFParsedFormula and CFVOParsedFormula have their own token and extra-data lengths. */
function formula(
	c: Cursor,
	ctx: Context,
	base: CellAddress,
	expected?: number,
): string | undefined {
	const size = c.u32();
	if (!size || size > 16384 || (expected !== undefined && size !== expected)) return undefined;
	const tokens = c.bytes(size);
	const extra = c.bytes(c.u32());
	const text = decodeFormula(tokens, extra, ctx.formulas, base);
	return text && stripFuturePrefixes(text);
}

function threshold(
	c: Cursor,
	ctx: Context,
	base: CellAddress,
	icon: boolean,
): CfvoThreshold | undefined {
	const type = (
		[undefined, 'num', 'min', 'max', 'percent', 'percentile', undefined, 'formula'] as const
	)[c.u32()];
	if (!type) return undefined;
	const number = c.f64();
	const save = c.u32();
	const inclusive = c.u32();
	const length = c.u32();
	const out: CfvoThreshold = { type };
	if (icon && save && !inclusive) out.gte = false;
	if (type === 'min' || type === 'max') return out;
	if (length) {
		const value = formula(c, ctx, base, length);
		if (!value || c.remaining) return undefined;
		out.value = value;
	} else {
		if (type === 'formula' || !Number.isFinite(number)) return undefined;
		out.value = String(number);
	}
	return out;
}

function visual(
	records: readonly XlsbRecord[],
	ctx: Context,
	base: CellAddress,
	start: number,
	priority: number,
): ConditionalRule | undefined {
	const first = records[0];
	const end = records[records.length - 1];
	if (first?.type !== start || end?.type !== start + 1 || end.data.length) return undefined;
	const header = new Cursor(first.data, ctx.part);
	const thresholds: CfvoThreshold[] = [];
	const colors: Color[] = [];
	for (const record of records.slice(1, -1)) {
		const c = new Cursor(record.data, ctx.part);
		if (record.type === RT.cfvo) {
			const value = threshold(c, ctx, base, start === RT.beginIconSet);
			if (!value) return undefined;
			thresholds.push(value);
		} else if (record.type === RT.color) {
			const color = toColor(c.color());
			if (!color || c.remaining) return undefined;
			colors.push(color);
		} else return undefined;
	}
	if (
		start === RT.beginColorScale &&
		!header.remaining &&
		thresholds.length === colors.length &&
		(colors.length === 2 || colors.length === 3)
	)
		return { type: 'colorScale', thresholds, colors, priority };
	if (start === RT.beginDatabar && header.remaining === 3) {
		const [min, max] = thresholds;
		const [color] = colors;
		const minLength = header.u8();
		const maxLength = header.u8();
		const showValue = header.u8();
		if (
			min &&
			max &&
			color &&
			thresholds.length === 2 &&
			colors.length === 1 &&
			minLength <= maxLength &&
			maxLength <= 100 &&
			showValue <= 1
		)
			return {
				type: 'dataBar',
				min,
				max,
				color,
				priority,
				minLength,
				maxLength,
				...(!showValue ? { showValue: false } : {}),
			};
	}
	if (start === RT.beginIconSet && header.remaining === 6 && !colors.length) {
		const iconSet = ICON_SETS[header.u32()];
		const flags = header.u16();
		if (iconSet && Number(iconSet[0]) === thresholds.length)
			return {
				type: 'iconSet',
				iconSet,
				thresholds,
				priority,
				...(flags & 2 ? { showValue: false } : {}),
				...(flags & 4 ? { reverse: true } : {}),
			};
	}
	return undefined;
}

function readRule(
	c: Cursor,
	records: readonly XlsbRecord[],
	ctx: Context,
	base: CellAddress,
): ConditionalRule | undefined {
	const kind = c.u32();
	const template = c.u32();
	const id = c.u32();
	const priority = c.i32();
	const param = c.u32();
	c.skip(8);
	const flags = c.u16();
	const first = c.u32();
	const second = c.u32();
	const gate = c.u32();
	const text = c.nullableWide();
	// A third formula conditionally hides a graphic. Painting it unconditionally would mislead.
	if (priority <= 0 || gate) return undefined;
	if (records.length) {
		const start =
			kind === 3 && template === 2
				? RT.beginColorScale
				: kind === 4 && template === 3
					? RT.beginDatabar
					: kind === 6 && template === 4
						? RT.beginIconSet
						: undefined;
		if (!start || first || second) return undefined;
		const rule = visual(records, ctx, base, start, priority);
		if (rule && flags & 2) rule.stopIfTrue = true;
		return rule;
	}
	const style = id === 0xffffffff ? {} : ctx.dxfs?.[id];
	if (!style) return undefined;
	const props = { priority, style, ...(flags & 2 ? { stopIfTrue: true } : {}) };
	if (kind === 1 && template === 0) {
		const operator = COMPARISON_OPERATORS[param - 1];
		if (!operator || !first || !!second !== param <= 2) return undefined;
		const a = formula(c, ctx, base);
		const b = second ? formula(c, ctx, base) : undefined;
		if (!a || (second && !b) || c.remaining) return undefined;
		return { type: 'cellIs', operator, formulas: b ? [a, b] : [a], ...props };
	}
	if (kind === 5 && template === 5 && param)
		return {
			type: 'top10',
			rank: param,
			...props,
			...(flags & 8 ? { bottom: true } : {}),
			...(flags & 16 ? { percent: true } : {}),
		};
	if (kind !== 2 || second) return undefined;
	if (template === 1 && first) {
		const value = formula(c, ctx, base);
		return value && !c.remaining ? { type: 'expression', formula: value, ...props } : undefined;
	}
	// The other templates carry generated formulas. Recreate them from their typed operands
	// on XML export, including when a structural edit moves the original range.
	if (template === 7) return { type: 'uniqueValues', ...props };
	if (template === 27) return { type: 'duplicateValues', ...props };
	const type = TEXT[param];
	if (template === 8 && type && text) return { type, text, ...props };
	const simple = SIMPLE[template - 9];
	if (simple) return { type: simple, ...props };
	const timePeriod = PERIODS[template - 15];
	if (timePeriod) return { type: 'timePeriod', timePeriod, ...props };
	if ([25, 26, 29, 30].includes(template) && param <= 3)
		return {
			type: 'aboveAverage',
			...props,
			...(param ? { stdDev: param } : {}),
			...(template === 26 || template === 30 ? { below: true } : {}),
			...(template >= 29 ? { equalAverage: true } : {}),
		};
	return undefined;
}

function readGroup(c: Cursor) {
	const count = c.u32();
	if (!count || c.u32()) return undefined; // Pivot-scoped rules need a PivotTable binding.
	const size = c.u32();
	if (!size || size * 16 !== c.remaining) return undefined;
	const format: ConditionalFormat = { ranges: [], rules: [] };
	for (let i = 0; i < size; i++) {
		const range = c.rfx();
		if (!onGrid(range)) return undefined;
		format.ranges.push(toRange(range));
	}
	const base = boundingStart(format.ranges);
	return base && { count, format, base };
}

/** Commit only closed groups. A damaged rule must not consume the following rule or sheet data. */
export class ConditionalFormats {
	private group: ReturnType<typeof readGroup>;
	private header: Cursor | undefined;
	private children: XlsbRecord[] = [];
	private lost = false;

	constructor(
		private readonly formats: ConditionalFormat[],
		private readonly ctx: Context,
	) {}

	get incomplete(): boolean {
		return this.lost || !!this.group || !!this.header;
	}

	read(record: XlsbRecord): void {
		const { type, data } = record;
		if (type === RT.beginCondFormatting14) this.lost = true;
		if (!this.group && type !== RT.beginCondFormatting) return;
		try {
			if (type === RT.beginCondFormatting) {
				if (this.group) this.lost = true;
				this.group = undefined;
				this.header = undefined;
				this.group = readGroup(new Cursor(data, this.ctx.part));
				if (!this.group) this.lost = true;
				return;
			}
			const group = this.group;
			if (!group) return;
			if (type === RT.endCondFormatting) {
				if (this.header || data.length || group.format.rules.length !== group.count)
					this.lost = true;
				if (group.format.rules.length) this.formats.push(group.format);
				this.group = undefined;
				this.header = undefined;
			} else if (type === RT.beginCFRule) {
				if (this.header) this.lost = true;
				this.header = new Cursor(data, this.ctx.part);
				this.children = [];
			} else if (type === RT.endCFRule) {
				const c = this.header;
				this.header = undefined;
				const rule = c && !data.length && readRule(c, this.children, this.ctx, group.base);
				if (rule) group.format.rules.push(rule);
				else this.lost = true;
			} else if (type !== RT.uid) {
				if (this.header && ((type >= RT.beginIconSet && type <= RT.cfvo) || type === RT.color)) {
					if (this.children.length < 9) this.children.push(record);
					else this.lost = true;
				} else this.lost = true;
			}
		} catch (error) {
			if (!(error instanceof XlsbError)) throw error;
			this.lost = true;
		}
	}
}
