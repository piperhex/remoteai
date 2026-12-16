import type { CellAddress, CellRange } from './address';
import type { CellValue } from './model';

/**
 * A summary function: the Summarize Values By choices and the per-field subtotal functions.
 * `count` counts non-empty values, `countNums` only numbers (Excel's COUNTA and COUNT).
 */
export type PivotAggregate =
	| 'sum'
	| 'count'
	| 'average'
	| 'min'
	| 'max'
	| 'product'
	| 'countNums'
	| 'stdDev'
	| 'stdDevp'
	| 'var'
	| 'varp';
/**
 * The subtotals of one row field. Without an entry the field shows the automatic subtotal (a
 * Total row, or the group row's value when subtotals sit above); an empty list shows none; a
 * list shows one subtotal row per function, below the group, computed from the source values.
 */
export interface PivotFieldSubtotals {
	field: string;
	functions: PivotAggregate[];
}
/** The units a date field can be grouped by, finest first (Excel's Group dialog order). */
export type PivotDateUnit =
	| 'seconds'
	| 'minutes'
	| 'hours'
	| 'days'
	| 'months'
	| 'quarters'
	| 'years';
/**
 * A date group on a date field (Group Selection): one derived field per unit, named
 * `Years (Date)`, replacing the date field on the axes. `start` and `end` (serials) are
 * automatic when omitted; `days` is the number of days per group when grouping by days only.
 */
export interface PivotDateGroup {
	field: string;
	by: PivotDateUnit[];
	start?: number;
	end?: number;
	days?: number;
	/**
	 * What a file written by Excel in another language (or with renamed group items) calls the
	 * group fields and their items, per unit: the field name and the item labels in item order,
	 * including the `<start` and `>end` items. Units that use the English names have no entry.
	 */
	localized?: Partial<Record<PivotDateUnit, { name: string; labels: string[] }>>;
}
/**
 * The captions a PivotTable writes into its cells. Excel takes them from its UI language, so a
 * workbook saved by a localized Excel holds them in that language: the row and column header
 * (`rowHeaderCaption`, `colHeaderCaption`), the grand total (`grandTotalCaption`), the Values
 * header (`dataCaption`) and the words of subtotal rows, which only the cached cells record.
 * Templates use `{0}` for the item (`{0} Total`) or the measure (`Total {0}`).
 */
export interface PivotCaptions {
	rowLabels: string;
	columnLabels: string;
	grandTotal: string;
	values: string;
	/** The report filter item that selects everything. */
	all: string;
	/** The label of a blank item. */
	blank: string;
	/** A group's automatic subtotal row or column. */
	subtotal: string;
	/** A measure's grand total, or its total with several measures. */
	measureTotal: string;
	/** The suffix of a custom subtotal row (`East Sum`). */
	functions: Record<PivotAggregate, string>;
	/** The default name of a value field (`Sum of {0}`). */
	aggregates: Record<PivotAggregate, string>;
}
/** A display name Excel keeps for an item of a field (`item/@n`), such as Eastern for East. */
export interface PivotItemName {
	field: string;
	item: CellValue;
	name: string;
}
/** Captions that differ from English; the rest keep their English text. */
export type PivotCaptionOverrides = Partial<Omit<PivotCaptions, 'functions' | 'aggregates'>> & {
	functions?: Partial<Record<PivotAggregate, string>>;
	aggregates?: Partial<Record<PivotAggregate, string>>;
};
export type PivotValuesPosition = 'last' | 'between' | 'first' | number;
export type PivotLayout = 'tabular' | 'compact' | 'outline';
export interface PivotPageFilter {
	field: string;
	/** Omitted means All; null selects the cached blank item. */
	item?: CellValue;
}
export interface PivotValueField {
	field: string;
	aggregate: PivotAggregate;
	caption: string;
	/**
	 * The number format code of the value field (`dataField/@numFmtId`, ECMA-376 Part 1, 18.10.1.21),
	 * which Excel applies to its values when it refreshes the report. Omitted: the source format.
	 */
	numberFormat?: string;
}
export interface PivotValueFieldOptions {
	field: string;
	aggregate?: PivotAggregate;
	caption?: string;
	/**
	 * The number format code of the value field (`dataField/@numFmtId`, ECMA-376 Part 1, 18.10.1.21),
	 * which Excel applies to its values when it refreshes the report. Omitted: the source format.
	 */
	numberFormat?: string;
}

/** Items hidden from one field (what a slicer or the item filter list sets). */
export interface PivotItemFilter {
	field: string;
	/** Cached items that are not shown. At least one item stays visible. */
	hidden: CellValue[];
}

/** A number group on a field (Group Field: starting at, ending at, by); integers only. */
export interface PivotFieldGroup {
	field: string;
	start: number;
	end: number;
	by: number;
}

/** The number format of a date field's items (`cacheField/@numFmtId`). */
export interface PivotDateFormat {
	field: string;
	numberFormat: string;
}

/** A date range filter (what a timeline sets): dates from `start` to `end` inclusive, as serials. */
export interface PivotDateFilter {
	field: string;
	start: number;
	end: number;
}

export interface PivotStyleOptions {
	/** An empty string clears the style. */
	name?: string;
	showRowHeaders?: boolean;
	showColHeaders?: boolean;
	showRowStripes?: boolean;
	showColStripes?: boolean;
}

export interface PivotDisplayOptions {
	rowGrandTotals?: boolean;
	colGrandTotals?: boolean;
	showHeaders?: boolean;
	showDrill?: boolean;
	blankRows?: boolean;
	collapsed?: boolean;
	style?: PivotStyleOptions;
}

/** Label filters (`pivotFilter/@type`, ECMA-376 Part 1, 18.18.71): wildcards apply to the text tests. */
export type PivotCaptionConditionKind =
	| 'captionEqual'
	| 'captionNotEqual'
	| 'captionBeginsWith'
	| 'captionNotBeginsWith'
	| 'captionEndsWith'
	| 'captionNotEndsWith'
	| 'captionContains'
	| 'captionNotContains'
	| 'captionGreaterThan'
	| 'captionGreaterThanOrEqual'
	| 'captionLessThan'
	| 'captionLessThanOrEqual'
	| 'captionBetween'
	| 'captionNotBetween';
/** Value filters: each item's total of one value field compared with a number. */
export type PivotValueConditionKind =
	| 'valueEqual'
	| 'valueNotEqual'
	| 'valueGreaterThan'
	| 'valueGreaterThanOrEqual'
	| 'valueLessThan'
	| 'valueLessThanOrEqual'
	| 'valueBetween'
	| 'valueNotBetween';
/** Top 10 filters: the top or bottom items by count, by percent of the total or by running sum. */
export type PivotTopConditionKind = 'count' | 'percent' | 'sum';

/** Date filters that compare each date with one or two dates (`pivotFilter/@type`, 18.18.72). */
export type PivotDateComparisonKind =
	| 'dateEqual'
	| 'dateNotEqual'
	| 'dateOlderThan'
	| 'dateOlderThanOrEqual'
	| 'dateNewerThan'
	| 'dateNewerThanOrEqual'
	| 'dateBetween'
	| 'dateNotBetween';
/**
 * Date filters on a period: relative to the day of the refresh (`today` to `yearToDate`), or a
 * quarter (`Q1`) or month (`M1`) of any year.
 */
export type PivotDatePeriodKind =
	| 'today'
	| 'yesterday'
	| 'tomorrow'
	| 'thisWeek'
	| 'lastWeek'
	| 'nextWeek'
	| 'thisMonth'
	| 'lastMonth'
	| 'nextMonth'
	| 'thisQuarter'
	| 'lastQuarter'
	| 'nextQuarter'
	| 'thisYear'
	| 'lastYear'
	| 'nextYear'
	| 'yearToDate'
	| 'Q1'
	| 'Q2'
	| 'Q3'
	| 'Q4'
	| 'M1'
	| 'M2'
	| 'M3'
	| 'M4'
	| 'M5'
	| 'M6'
	| 'M7'
	| 'M8'
	| 'M9'
	| 'M10'
	| 'M11'
	| 'M12';

/**
 * A label, value or Top 10 filter on a row field. `field` is the filtered row field (the outer
 * row field when omitted); inner fields are filtered within each item of the fields above them.
 * `value2` is the upper bound of the between kinds; `measure` indexes the value fields.
 */
export type PivotCondition =
	| { kind: PivotCaptionConditionKind; value: string; value2?: string; field?: string }
	| {
			kind: PivotValueConditionKind;
			measure: number;
			value: number;
			value2?: number;
			field?: string;
	  }
	| {
			kind: PivotTopConditionKind;
			measure: number;
			value: number;
			bottom?: boolean;
			field?: string;
	  }
	/**
	 * A date filter on a date field on the rows or columns, or on the date field whose groups
	 * (`Years (Date)`) are on them. `value` and `value2` are date serials; `wholeDay` compares
	 * whole days, ignoring the time of day.
	 */
	| {
			kind: PivotDateComparisonKind;
			value: number;
			value2?: number;
			wholeDay?: boolean;
			field?: string;
	  }
	/**
	 * A date filter on a period. For the periods relative to today, `value` and `value2` hold the
	 * dates from and before which the last refresh kept dates (what Excel saves); a refresh
	 * evaluates the period again for its own day.
	 */
	| { kind: PivotDatePeriodKind; value?: number; value2?: number; field?: string };

/** A calculated Values field evaluating SUM(source field) times a constant in each group. */
export interface PivotCalculatedField {
	name: string;
	field: string;
	factor: number;
	caption: string;
}

/**
 * A calculated field (`cacheField/@formula`): a formula over the source fields (names, or
 * quoted names such as `'Unit Price'`) and other calculated fields. Each report cell evaluates it
 * with every field replaced by that field's sum in the cell. A value field shows it by naming it
 * as its `field` (always summed).
 */
export interface PivotFormulaField {
	name: string;
	/** As Excel stores it, without the leading `=`. */
	formula: string;
}

/**
 * A calculated item (`pivotCacheDefinition/calculatedItems`, ECMA-376 Part 1, 18.10): an item
 * of one field computed from that field's other items, such as `Both` with `Region[East]+Region[West]`.
 * Every report cell evaluates the formula with each item replaced by its sum in the cell (zero
 * when the item has no records there); subtotals and grand totals add the item's cells like any
 * other item. While its field is on no axis the item adds nothing, as in Excel.
 */
export interface PivotCalculatedItem {
	/** The field the item belongs to. */
	field: string;
	/** The item's name, unique among the field's items. */
	name: string;
	/** As Excel stores it, without the leading `=`: `Region[East]+Region['North East']`. */
	formula: string;
	/** Formulas for individual intersections. Store values so refresh can reorder the cache. */
	overrides?: { when: { field: string; item: CellValue }[]; formula: string }[];
}

/** An original data pilot definition. Sheet identities prevent a copy from
 * reviving a removed report or binding to a replacement source by name. */
export interface OpenDocumentReport {
	name: string;
	owner: number;
	sourceId: number;
	source: CellRange;
	location: CellRange;
	xml: string;
	editable: boolean;
}

/** A worksheet-range pivot with any number of row and column fields and sixteen measures. */
export interface PivotTable {
	name: string;
	display?: PivotDisplayOptions;
	condition?: PivotCondition;
	/** Filters on further row fields (one per field, each naming its `field`), applied in order. */
	moreConditions?: PivotCondition[];
	calculatedField?: PivotCalculatedField;
	/** Calculated fields with general formulas, in cache order; exclusive with `calculatedField`. */
	formulaFields?: PivotFormulaField[];
	/** Calculated items in cache order. Each formula names items from its own field. */
	calculatedItems?: PivotCalculatedItem[];
	/** Qualified A1 source range, rewritten with the workbook's other references. */
	source: string;
	rowField: string;
	layout?: PivotLayout;
	subtotalPosition?: 'top' | 'bottom';
	secondRowField?: string;
	/** The third and following row fields, outermost first. Requires `secondRowField`. */
	moreRowFields?: string[];
	/** Automatic outer-field totals below each group. Defaults to true. */
	subtotals?: boolean;
	/** Per-field subtotal functions; overrides `subtotals` for the fields it names. */
	fieldSubtotals?: PivotFieldSubtotals[];
	/** Date groups: each adds derived fields (`Years (Date)`) usable as row fields. */
	dateGroups?: PivotDateGroup[];
	/** Repeat outer labels on detail rows. Defaults to false. */
	repeatLabels?: boolean;
	columnField?: string;
	/** The second and following column fields, outermost first. Requires `columnField`. */
	moreColumnFields?: string[];
	pageFilter?: PivotPageFilter;
	/** Hidden items per field (slicers, filter lists); the cache keeps every record. */
	itemFilters?: PivotItemFilter[];
	/** Number groups: the field shows buckets (`0-9`, `10-19`) instead of its values. */
	fieldGroups?: PivotFieldGroup[];
	/**
	 * Date range from a timeline. The field is one of `dateFields`.
	 */
	dateFilter?: PivotDateFilter;
	/** Additional timelines on distinct date fields, applied together with `dateFilter`. */
	moreDateFilters?: PivotDateFilter[];
	/**
	 * Cache fields that hold only dates, written as date items: on the axes, measured, grouped or
	 * on no axis (for timelines), and in the report filter.
	 */
	dateFields?: string[];
	/**
	 * The number formats of date fields that do not use the short date (`m/d/yyyy`, format 14):
	 * the source column's format, which Excel gives the cache field and the item cells.
	 */
	dateFormats?: PivotDateFormat[];
	/** The workbook uses the 1904 date system (date groups need it to read serials). */
	date1904?: boolean;
	/** `x14:pivotCacheDefinition/@pivotCacheId`, the identity slicers use to find the cache. */
	slicerCacheId?: number;
	/**
	 * Captions in the language of the file or of the editor that authored the report. Omitted
	 * means English; a loaded file holds what its cached cells and attributes use.
	 */
	captions?: PivotCaptionOverrides;
	/** Item display names the file carries; they replace the item's value in the cells. */
	itemNames?: PivotItemName[];
	valueField: string;
	aggregate: PivotAggregate;
	valueCaption: string;
	/** The number format of the first value field (`dataField/@numFmtId`). */
	valueNumberFormat?: string;
	/** Extra measures in Values axis order. The existing value fields remain the primary measure. */
	additionalValues?: PivotValueField[];
	/** Values on rows require multiple measures; any number of row and column fields. */
	valuesAxis?: 'columns' | 'rows';
	/**
	 * Where the row Values sit among the row fields: after them by default, `'first'` before
	 * them, `'between'` after the first one, or the number of row fields that precede them.
	 */
	valuesPosition?: PivotValuesPosition;
	/** Cached source fields and records. Refresh replaces these together with the output cells. */
	fields: string[];
	records: CellValue[][];
	location: CellRange;
	/** Loaded definitions remain verbatim until an explicit edit or refresh. */
	partName?: string;
	cacheId?: number;
	sourceXml?: string;
	dirty?: boolean;
}

export interface PivotTableOptions {
	source: string;
	rowField: string;
	layout?: PivotLayout;
	subtotalPosition?: 'top' | 'bottom';
	secondRowField?: string;
	moreRowFields?: string[];
	subtotals?: boolean;
	fieldSubtotals?: PivotFieldSubtotals[];
	dateGroups?: PivotDateGroup[];
	repeatLabels?: boolean;
	columnField?: string;
	moreColumnFields?: string[];
	pageFilter?: PivotPageFilter;
	fieldGroups?: PivotFieldGroup[];
	valueField: string;
	/** The number format of the value field (`dataField/@numFmtId`). */
	valueNumberFormat?: string;
	additionalValues?: PivotValueFieldOptions[];
	valuesAxis?: 'columns' | 'rows';
	valuesPosition?: PivotValuesPosition;
	aggregate?: PivotAggregate;
	name?: string;
	/** The captions of the new report; English when omitted. */
	captions?: PivotCaptionOverrides;
	/** The editor language (`de`, `es-ES`): the captions Excel writes in that UI language. */
	locale?: string;
}

export type PivotTablePatch = Partial<
	Pick<
		PivotTable,
		| 'rowField'
		| 'layout'
		| 'subtotalPosition'
		| 'secondRowField'
		| 'subtotals'
		| 'repeatLabels'
		| 'columnField'
		| 'valueField'
		| 'valueCaption'
		| 'aggregate'
		| 'valuesAxis'
		| 'valuesPosition'
	>
> & {
	name?: string;
	source?: string;
	destination?: CellAddress;
	/** The number format of the first value field; `null` removes it. */
	valueNumberFormat?: string | null;
	display?: PivotDisplayOptions;
	condition?: PivotCondition | null;
	/** Replaces the filters on further row fields (an empty list removes them). */
	moreConditions?: PivotCondition[];
	calculatedField?: Omit<PivotCalculatedField, 'caption'> | null;
	/** Replaces the calculated fields (an empty list removes them and the value fields showing them). */
	formulaFields?: PivotFormulaField[];
	/** Replaces the calculated items (an empty list removes them). */
	calculatedItems?: PivotCalculatedItem[];
	/** Replaces the third and following row fields (an empty list removes them). */
	moreRowFields?: string[];
	/** Replaces the second and following column fields (an empty list removes them). */
	moreColumnFields?: string[];
	/** Replaces every per-field subtotal setting (an empty list restores Automatic). */
	fieldSubtotals?: PivotFieldSubtotals[];
	/** Replaces every date group (an empty list ungroups the dates). */
	dateGroups?: PivotDateGroup[];
	additionalValues?: PivotValueFieldOptions[];
	pageFilter?: PivotPageFilter | null;
	/** Replaces the hidden source items (an empty list clears the filters). */
	itemFilters?: PivotItemFilter[];
	/** Replaces every number group (an empty list ungroups). */
	fieldGroups?: PivotFieldGroup[];
};
