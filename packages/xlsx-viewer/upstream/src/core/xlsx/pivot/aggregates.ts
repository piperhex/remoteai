// The summary functions a PivotTable value field may use, in their own module so the Yjs mapping
// (`collab/pivot-spec.ts`) checks a shared PivotTable without loading the pivot engine.
export const PIVOT_AGGREGATES = [
	'sum',
	'count',
	'average',
	'min',
	'max',
	'product',
	'countNums',
	'stdDev',
	'stdDevp',
	'var',
	'varp',
] as const;
