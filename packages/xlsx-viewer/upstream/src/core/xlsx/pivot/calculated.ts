import { elements, type XmlElement } from '../../xml/index';
import type { PivotCalculatedField, PivotFormulaField, PivotTable } from '../model';
import { att, decodeEscapes } from '../read/xml-util';

const identifier = /^[A-Za-z_][A-Za-z0-9_]{0,254}$/;

export function supportsPivotCalculatedField(pivot: PivotTable): boolean {
	return !(
		pivot.columnField ||
		pivot.pageFilter ||
		pivot.valuesAxis === 'rows' ||
		pivot.condition ||
		pivot.dateGroups?.length ||
		pivot.fieldSubtotals?.some(({ functions }) => functions.length) ||
		(pivot.additionalValues?.length ?? 0) >= 15
	);
}

export function validatePivotCalculatedField(pivot: PivotTable): void {
	const calculated = pivot.calculatedField;
	if (!calculated) return;
	const caption = calculated.caption.toLowerCase();
	if (
		!supportsPivotCalculatedField(pivot) ||
		!identifier.test(calculated.name) ||
		!identifier.test(calculated.field) ||
		!pivot.fields.includes(calculated.field) ||
		pivot.fields.some((name) => name.toLowerCase() === calculated.name.toLowerCase()) ||
		!calculated.caption ||
		calculated.caption.length > 255 ||
		[
			pivot.valueCaption,
			...pivot.fields,
			calculated.name,
			...(pivot.additionalValues ?? []).map((v) => v.caption),
		].some((name) => name.toLowerCase() === caption) ||
		!Number.isFinite(calculated.factor) ||
		pivot.dateFields?.includes(calculated.field)
	)
		throw new Error(
			'Choose a unique calculated field name, a source field and a finite multiplier.',
		);
}

/** Calculated cache fields follow every source and group field. */
export function splitCalculatedCacheField(allFields: XmlElement[]) {
	const formulas = allFields.filter((field) => field.hasAttribute('formula'));
	const first = allFields.length - formulas.length;
	if (formulas.some((field, index) => allFields[first + index] !== field))
		throw new Error('Calculated PivotTable fields must follow the source fields.');
	return {
		groupedFields: allFields.slice(0, first),
		formula: formulas.length === 1 ? formulas[0] : undefined,
		formulas,
	};
}

export function readPivotCalculatedField(
	formula: XmlElement | undefined,
	dataFields: XmlElement[],
	cacheFieldCount: number,
): PivotCalculatedField | undefined {
	if (!formula) return;
	const last = dataFields.at(-1);
	if (dataFields.length <= 1 || !last || att(last, 'fld') !== String(cacheFieldCount - 1))
		throw new Error('Unsupported calculated PivotTable field.');
	return parseCalculatedField(formula, last);
}

export function assertPivotFieldPlacement(
	tableFields: XmlElement[],
	/** The first calculated field; every field from it on may only carry `dragTo*="0"`. */
	calculatedIndex: number,
): void {
	if (
		tableFields.some((field, index) =>
			['dragToRow', 'dragToCol', 'dragToPage'].some(
				(option) =>
					field.hasAttribute(option) &&
					(calculatedIndex < 0 || index < calculatedIndex || att(field, option) !== '0'),
			),
		)
	)
		throw new Error('Unsupported PivotTable field placement restrictions.');
}

function parseCalculatedField(cacheField: XmlElement, dataField: XmlElement): PivotCalculatedField {
	const formula = cacheField.getAttribute('formula') ?? '';
	const parts = /^([A-Za-z_][A-Za-z0-9_]{0,254})\*(-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?)$/.exec(
		formula,
	);
	const name = decodeEscapes(cacheField.getAttribute('name') ?? '');
	const caption = decodeEscapes(dataField.getAttribute('name') ?? '');
	if (
		!parts ||
		!name ||
		!caption ||
		cacheField.getAttribute('databaseField') !== '0' ||
		cacheField.getAttribute('numFmtId') !== '0' ||
		elements(cacheField).length ||
		(dataField.getAttribute('subtotal') ?? 'sum') !== 'sum' ||
		(dataField.getAttribute('showDataAs') ?? 'normal') !== 'normal'
	)
		throw new Error('Unsupported calculated PivotTable field.');
	return { name, field: parts[1]!, factor: Number(parts[2]), caption };
}

/** General calculated cache fields: a name and a formula, no items and no number format. */
export function readPivotFormulaFields(formulas: XmlElement[]): PivotFormulaField[] {
	return formulas.map((field) => {
		const name = decodeEscapes(field.getAttribute('name') ?? '');
		const formula = decodeEscapes(field.getAttribute('formula') ?? '');
		if (
			!name ||
			!formula ||
			field.getAttribute('databaseField') !== '0' ||
			(field.getAttribute('numFmtId') ?? '0') !== '0' ||
			elements(field).length
		)
			throw new Error('Unsupported calculated PivotTable field.');
		return { name, formula };
	});
}
