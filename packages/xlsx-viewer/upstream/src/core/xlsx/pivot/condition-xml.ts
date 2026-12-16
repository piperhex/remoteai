import { NS, children, elements, first, parseXml, type XmlElement } from '../../xml/index';
import type { PivotCondition, PivotTable } from '../model';
import { pivotDateFilters } from './date-filters';
import { attrs, encodeEscapes } from '../write/xml-out';
import { att, decodeEscapes } from '../read/xml-util';
import {
	PIVOT_CAPTION_CONDITIONS,
	PIVOT_TOP_CONDITIONS,
	PIVOT_VALUE_CONDITIONS,
	captionPattern,
	conditionField,
	isBetweenCondition,
	isCaptionCondition,
	isTopCondition,
	pivotConditions,
} from './condition';
import {
	PIVOT_DATE_COMPARISONS,
	PIVOT_DATE_PERIODS,
	isDateComparison,
	isDateCondition,
	isDatePeriod,
} from './date-condition';

const X15 = 'http://schemas.microsoft.com/office/spreadsheetml/2010/11/main';
/** Excel's Whole Days box on a date filter (`x15:pivotFilter/@useWholeDay`). */
const WHOLE_DAY = `<extLst><ext uri="{0605FD5F-26C8-4aeb-8148-2DB25E43C511}" xmlns:x15="${X15}"><x15:pivotFilter useWholeDay="1"/></ext></extLst>`;
/** The `customFilter` operator of each date comparison (measured in Excel 16). */
const DATE_OPERATORS: Record<string, string | undefined> = {
	dateEqual: undefined,
	dateNotEqual: 'notEqual',
	dateOlderThan: 'lessThan',
	dateOlderThanOrEqual: 'lessThanOrEqual',
	dateNewerThan: 'greaterThan',
	dateNewerThanOrEqual: 'greaterThanOrEqual',
};

const OPERATORS: Record<string, string | undefined> = {
	Equal: undefined,
	NotEqual: 'notEqual',
	GreaterThan: 'greaterThan',
	GreaterThanOrEqual: 'greaterThanOrEqual',
	LessThan: 'lessThan',
	LessThanOrEqual: 'lessThanOrEqual',
};

/** A `~`-escaped literal Excel lists as a checklist item instead of a wildcard test. */
function literalCaption(pattern: string): string | undefined {
	if (!/[*?]/.test(pattern)) return pattern;
	const tokens = pattern.match(/~[\s\S]|[*?]/g) ?? [];
	if (tokens.some((token) => token.length === 1)) return undefined;
	return pattern.replace(/~([\s\S]|$)/g, '$1');
}

const custom = (operator: string | undefined, val: string | number) =>
	`<customFilter${attrs({ operator, val })}/>`;

/** The `filterColumn` criteria Excel writes for a filter (measured per kind in Excel 16). */
function criteriaXml(c: PivotCondition): string {
	if (isDatePeriod(c))
		return `<dynamicFilter${attrs({ type: c.kind, val: c.value, maxVal: c.value2 })}/>`;
	if (isDateComparison(c) && !isBetweenCondition(c))
		return `<customFilters>${custom(DATE_OPERATORS[c.kind], c.value)}</customFilters>`;
	if (isTopCondition(c))
		return `<top10${attrs({ top: c.bottom ? false : undefined, percent: c.kind === 'percent' ? true : undefined, val: c.value, filterVal: c.value })}/>`;
	const text = isCaptionCondition(c);
	const value = (v: string | number | undefined) =>
		typeof v === 'string' ? encodeEscapes(v) : (v ?? 0);
	if (isBetweenCondition(c)) {
		const high = value(c.value2 ?? (text ? '' : 0));
		return /Not/.test(c.kind)
			? `<customFilters>${custom('lessThan', value(c.value))}${custom('greaterThan', high)}</customFilters>`
			: `<customFilters and="1">${custom('greaterThanOrEqual', value(c.value))}${custom('lessThanOrEqual', high)}</customFilters>`;
	}
	if (c.kind === 'captionEqual') {
		const literal = literalCaption(c.value);
		if (literal !== undefined)
			return `<filters><filter${attrs({ val: encodeEscapes(literal) })}/></filters>`;
	}
	if (isCaptionCondition(c) && /With$|Contains$/.test(c.kind))
		return `<customFilters>${custom(/Not/.test(c.kind) ? 'notEqual' : undefined, encodeEscapes(captionPattern(c)))}</customFilters>`;
	const operator = OPERATORS[c.kind.replace(/^(caption|value)/, '')];
	return `<customFilters>${custom(operator, value(c.value))}</customFilters>`;
}

/** Both named timeline ranges and field conditions live in the same filters collection. */
export function pivotConditionsXml(pivot: PivotTable, previous?: XmlElement): string {
	const old = new Map<number, XmlElement>();
	const used = new Set<number>();
	for (const node of previous ? children(previous, 'filter', NS.x) : []) {
		const id = Number(att(node, 'id'));
		if (!Number.isInteger(id) || id < 0 || used.has(id)) continue;
		used.add(id);
		old.set(Number(att(node, 'fld')), node);
	}
	let next = 1;
	const entries = (c: PivotCondition, timeline = false) => {
		const field = conditionField(pivot, c);
		const fld = pivot.fields.indexOf(field);
		const source = old.get(fld);
		old.delete(fld);
		while (used.has(next)) next++;
		const id = source ? Number(att(source, 'id')) : next++;
		const text = isCaptionCondition(c);
		return `<filter${attrs({
			fld,
			type: c.kind,
			evalOrder: -1,
			id,
			name: timeline ? (att(source, 'name') ?? field) : undefined,
			iMeasureFld: 'measure' in c ? c.measure : undefined,
			stringValue1: text ? encodeEscapes(c.value) : undefined,
			stringValue2: text && c.value2 !== undefined ? encodeEscapes(c.value2) : undefined,
		})}><autoFilter ref="A1"><filterColumn colId="0">${criteriaXml(c)}</filterColumn></autoFilter>${isDateComparison(c) && c.wholeDay ? WHOLE_DAY : ''}</filter>`;
	};
	const body = pivotConditions(pivot).map((c) => entries(c));
	for (const range of pivotDateFilters(pivot))
		body.push(
			entries(
				{
					kind: 'dateBetween',
					field: range.field,
					value: Math.floor(range.start),
					value2: Math.floor(range.end),
					wholeDay: true,
				},
				true,
			),
		);
	return `<filters count="${body.length}">${body.join('')}</filters>`;
}

/** Element name, attributes (sorted) and children: equal trees describe the same filter. */
function canonical(node: XmlElement, skip: ReadonlySet<string> = new Set()): string {
	const names = Array.from({ length: node.attributes.length }, (_, i) => node.attributes.item(i)!)
		.filter((attr) => !attr.name.startsWith('xmlns') && !skip.has(attr.name))
		.map((attr) => `${attr.name}=${attr.value}`)
		.sort();
	return `${node.localName}[${names.join(',')}](${elements(node)
		.map((child) => canonical(child, skip))
		.join('')})`;
}

const KINDS = new Set<string>([
	...PIVOT_CAPTION_CONDITIONS,
	...PIVOT_VALUE_CONDITIONS,
	...PIVOT_TOP_CONDITIONS,
	...PIVOT_DATE_COMPARISONS,
	...PIVOT_DATE_PERIODS,
]);

/** Timeline entries are named. A report can also carry ordinary filters on other fields. */
export function hasPivotConditions(root: XmlElement): boolean {
	const list = first(root, 'filters', NS.x);
	return !!list && children(list, 'filter', NS.x).some((filter) => !filter.hasAttribute('name'));
}

const number = (raw: string | null | undefined): number => {
	if (raw == null || !raw.trim()) return NaN;
	return Number(raw);
};

/**
 * The label, value and Top 10 filters of a table on its row fields. Each one is rebuilt from its
 * type and arguments and must serialize back to the criteria the file holds; anything else
 * (several criteria Excel would not write, filters on other fields) keeps the table preserved.
 */
export function readPivotConditions(
	root: XmlElement,
	pivot: Pick<PivotTable, 'fields' | 'rowField'>,
	rowFields: readonly string[],
	/** The fields a date filter can name (see `pivotDateFilterFields`). */
	dateFilterFields: readonly string[] = [],
): PivotCondition[] {
	const list = first(root, 'filters', NS.x);
	if (!list) return [];
	const entries = children(list, 'filter', NS.x);
	if (att(list, 'count') !== String(entries.length) || elements(list).length !== entries.length)
		throw new Error('Unsupported PivotTable filters.');
	const fields = new Set<string>();
	return entries
		.filter((filter) => !filter.hasAttribute('name'))
		.map((filter) => {
			const kind = att(filter, 'type') ?? '';
			const name = pivot.fields[Number(att(filter, 'fld'))];
			const dated = (PIVOT_DATE_COMPARISONS as readonly string[])
				.concat(PIVOT_DATE_PERIODS)
				.includes(kind);
			if (
				!KINDS.has(kind) ||
				!name ||
				!(dated ? dateFilterFields : rowFields).includes(name) ||
				fields.has(name)
			)
				throw new Error('Unsupported PivotTable filter.');
			fields.add(name);
			const column = first(first(filter, 'autoFilter', NS.x), 'filterColumn', NS.x);
			const top10 = first(column, 'top10', NS.x);
			const at = name === pivot.rowField ? {} : { field: name };
			let condition: PivotCondition;
			if (dated) condition = readDateCondition(filter, column, kind, at);
			else if ((PIVOT_CAPTION_CONDITIONS as readonly string[]).includes(kind)) {
				const value = att(filter, 'stringValue1');
				const value2 = att(filter, 'stringValue2');
				if (value == null) throw new Error('Unsupported PivotTable filter.');
				condition = {
					kind: kind as Extract<PivotCondition, { value: string }>['kind'],
					value: decodeEscapes(value),
					...(value2 != null ? { value2: decodeEscapes(value2) } : {}),
					...at,
				};
			} else {
				const measure = att(filter, 'iMeasureFld') ?? '';
				if (!/^\d+$/.test(measure)) throw new Error('Unsupported PivotTable filter.');
				if ((PIVOT_TOP_CONDITIONS as readonly string[]).includes(kind)) {
					condition = {
						kind: kind as 'count' | 'percent' | 'sum',
						measure: Number(measure),
						value: number(att(top10, 'val')),
						...(att(top10, 'top') === '0' ? { bottom: true } : {}),
						...at,
					};
				} else {
					const bounds = children(
						first(column, 'customFilters', NS.x) ?? filter,
						'customFilter',
						NS.x,
					);
					const between = /Between$/.test(kind);
					condition = {
						kind: kind as Extract<PivotCondition, { value2?: number }>['kind'],
						measure: Number(measure),
						value: number(att(bounds[0], 'val')),
						...(between ? { value2: number(att(bounds[1], 'val')) } : {}),
						...at,
					} as PivotCondition;
				}
			}
			const expected = parseXml(
				`<root xmlns="${NS.x}">${pivotConditionsXml({ ...pivot, condition, sourceXml: '' } as PivotTable)}</root>`,
			).documentElement;
			const mine = first(first(expected, 'filters', NS.x), 'filter', NS.x)!;
			const skip = new Set(['id', 'filterVal']);
			if (
				canonical(mine, skip) !== canonical(filter, skip) ||
				(top10 &&
					att(top10, 'filterVal') !== undefined &&
					!Number.isFinite(number(att(top10, 'filterVal'))))
			)
				throw new Error('Unsupported PivotTable filter criteria.');
			return condition;
		});
}

/** A date filter from its `customFilters` bounds or its `dynamicFilter` range. */
function readDateCondition(
	filter: XmlElement,
	column: XmlElement | undefined,
	kind: string,
	at: { field?: string },
): PivotCondition {
	const dynamic = first(column, 'dynamicFilter', NS.x);
	if (dynamic) {
		const val = att(dynamic, 'val');
		const max = att(dynamic, 'maxVal');
		return {
			kind: kind as Extract<PivotCondition, { value?: number }>['kind'],
			...(val !== undefined ? { value: number(val) } : {}),
			...(max !== undefined ? { value2: number(max) } : {}),
			...at,
		} as PivotCondition;
	}
	const bounds = children(first(column, 'customFilters', NS.x) ?? filter, 'customFilter', NS.x);
	const ext = first(first(filter, 'extLst', NS.x), 'ext', NS.x);
	const whole = att(first(ext, 'pivotFilter', X15), 'useWholeDay') === '1';
	const condition = {
		kind,
		value: number(att(bounds[0], 'val')),
		...(/Between$/.test(kind) ? { value2: number(att(bounds[1], 'val')) } : {}),
		...(whole ? { wholeDay: true } : {}),
		...at,
	} as PivotCondition;
	if (!isDateCondition(condition) || !Number.isFinite(condition.value))
		throw new Error('Unsupported PivotTable filter.');
	return condition;
}
