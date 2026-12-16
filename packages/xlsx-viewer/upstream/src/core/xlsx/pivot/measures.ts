import {
	isCellError,
	type CellValue,
	type PivotAggregate,
	type PivotTable,
	type PivotValueField,
	type PivotValueFieldOptions,
} from '../model';
import { pivotMeasureName, type CaptionHolder } from './captions';
import { PIVOT_AGGREGATES } from './data';
import { pivotFormulaField, pivotFormulaValue } from './formula-fields';
import { measureRow } from './groups';

export const pivotMeasures = (
	pivot: Pick<
		PivotTable,
		| 'valueField'
		| 'aggregate'
		| 'valueCaption'
		| 'valueNumberFormat'
		| 'additionalValues'
		| 'calculatedField'
	>,
): PivotValueField[] => [
	{
		field: pivot.valueField,
		aggregate: pivot.aggregate,
		caption: pivot.valueCaption,
		...(pivot.valueNumberFormat ? { numberFormat: pivot.valueNumberFormat } : {}),
	},
	...(pivot.additionalValues ?? []),
	...(pivot.calculatedField
		? [
				{
					field: pivot.calculatedField.name,
					aggregate: 'sum' as const,
					caption: pivot.calculatedField.caption,
				},
			]
		: []),
];
export function normalizedPivotMeasures(
	values: readonly PivotValueFieldOptions[],
	pivot?: CaptionHolder,
): PivotValueField[] {
	if (!Array.isArray(values) || values.length > 15)
		throw new Error('Choose between one and sixteen PivotTable value fields.');
	return values.map((value) => {
		if (!value || typeof value.field !== 'string')
			throw new Error('Choose valid PivotTable value fields.');
		const aggregate = value.aggregate ?? 'sum';
		if (!PIVOT_AGGREGATES.includes(aggregate))
			throw new Error('Choose a valid PivotTable aggregate.');
		if (value.numberFormat !== undefined && typeof value.numberFormat !== 'string')
			throw new Error('Choose a valid PivotTable value number format.');
		return {
			field: value.field,
			aggregate,
			caption: value.caption ?? pivotMeasureName(aggregate, value.field, pivot),
			...(value.numberFormat ? { numberFormat: value.numberFormat } : {}),
		};
	});
}

const DIV0: CellValue = { error: '#DIV/0!' };

/** Sample (n - 1) or population (n) variance of at least one number, two-pass for accuracy. */
function variance(numbers: readonly number[], sample: boolean): CellValue {
	const n = numbers.length;
	if (n < (sample ? 2 : 1)) return DIV0;
	const mean = numbers.reduce((total, value) => total + value, 0) / n;
	const squares = numbers.reduce((total, value) => total + (value - mean) ** 2, 0);
	return squares / (sample ? n - 1 : n);
}

/** Every measure uses its own source values, including errors and missing intersections. */
export function aggregateValues(
	records: readonly CellValue[][],
	field: number,
	type: PivotAggregate,
): CellValue {
	if (!records.length) return null;
	const values = records.map((record) => measureRow(record)[field] ?? null);
	if (type === 'count') return values.filter((value) => value !== null && value !== '').length;
	if (type === 'countNums') return values.filter((value) => typeof value === 'number').length;
	const error = values.find(isCellError);
	if (error) return error;
	const numbers = values.filter((value): value is number => typeof value === 'number');
	if (type === 'var' || type === 'varp' || type === 'stdDev' || type === 'stdDevp') {
		const result = variance(numbers, type === 'var' || type === 'stdDev');
		return typeof result === 'number' && (type === 'stdDev' || type === 'stdDevp')
			? Math.sqrt(result)
			: result;
	}
	if (!numbers.length) return type === 'average' ? DIV0 : 0;
	if (type === 'min') return numbers.reduce((a, b) => Math.min(a, b));
	if (type === 'max') return numbers.reduce((a, b) => Math.max(a, b));
	if (type === 'product') return numbers.reduce((total, value) => total * value, 1);
	const sum = numbers.reduce((total, value) => total + value, 0);
	return type === 'average' ? sum / numbers.length : sum;
}
// A calculated item has one formula result per displayed measure. Two measures can use
// the same source field and different aggregations, so a source column cannot store them.
const calculatedValues = new WeakMap<CellValue[], Map<string, CellValue>>();
const measureKey = (measure: PivotValueField) => `${measure.aggregate}\u0000${measure.field}`;

export function setCalculatedValue(
	row: CellValue[],
	measure: PivotValueField,
	value: CellValue,
): void {
	let values = calculatedValues.get(row);
	if (!values) calculatedValues.set(row, (values = new Map()));
	values.set(measureKey(measure), value);
}

export const pivotMeasureNumber = (
	pivot: Pick<PivotTable, 'fields' | 'calculatedField' | 'formulaFields'>,
	records: readonly CellValue[][],
	measure: PivotValueField,
): CellValue => {
	if (records.some((record) => calculatedValues.has(record))) {
		const key = measureKey(measure);
		const original: CellValue[][] = [];
		const results: CellValue[][] = [];
		for (const record of records) {
			const values = calculatedValues.get(record);
			if (values) results.push([values.get(key) ?? null]);
			else original.push(record);
		}
		if (original.length) results.unshift([pivotMeasureNumber(pivot, original, measure)]);
		return results.length === 1 ? results[0]![0]! : aggregateValues(results, 0, 'sum');
	}
	if (pivot.formulaFields && pivotFormulaField(pivot, measure.field))
		return pivotFormulaValue(pivot, records, measure.field);
	const calculated = pivot.calculatedField;
	if (!calculated || measure.field !== calculated.name)
		return aggregateValues(records, pivot.fields.indexOf(measure.field), measure.aggregate);
	const sum = aggregateValues(records, pivot.fields.indexOf(calculated.field), 'sum');
	if (typeof sum !== 'number') return sum;
	const result = sum * calculated.factor;
	return Number.isFinite(result) ? result : { error: '#NUM!' };
};
export const pivotNumbers = (pivot: PivotTable, records: readonly CellValue[][]): CellValue[] =>
	pivotMeasures(pivot).map((measure) => pivotMeasureNumber(pivot, records, measure));
