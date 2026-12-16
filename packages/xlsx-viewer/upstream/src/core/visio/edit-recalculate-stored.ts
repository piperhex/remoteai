import { analyzeVisioFormula, parseVisioFormula } from './formula';
import { referenceKey, type VisioRecalculationContext } from './edit-recalculate-context';
import { isBooleanLiteral, type IndexedCell } from './edit-recalculate-types';

export const DEFAULT_SHAPE_CELLS = (
	[
		['LocPinX', 'Width', 0.5],
		['LocPinY', 'Height', 0.5],
		['TxtWidth', 'Width', 1],
		['TxtHeight', 'Height', 1],
		['TxtPinX', 'Width', 0.5],
		['TxtPinY', 'Height', 0.5],
		['TxtLocPinX', 'TxtWidth', 0.5],
		['TxtLocPinY', 'TxtHeight', 0.5],
	] as const
).map(([cell, dimension, scale]) => ({
	cell,
	cellLower: cell.toLowerCase(),
	dimLower: dimension.toLowerCase(),
	formula: parseVisioFormula(`${dimension}*${scale}`),
}));

/**
 * A formula on a page or document sheet is not recalculated here (those sheets are not rewritten):
 * its dependencies are followed so an edit that reaches it is reported, and its cache stands in.
 */
export function followStoredFormula(
	item: IndexedCell,
	source: string,
	context: VisioRecalculationContext | undefined,
	follow: boolean | undefined,
): void {
	try {
		const analysis = analyzeVisioFormula(parseVisioFormula(source, { qualified: true }), {
			literalIndirect: true,
		});
		item.dependencies = analysis.references
			.filter((ref) => !isBooleanLiteral(ref))
			.map((ref) => referenceKey(ref, item, context));
		// It may read cells its text does not name.
		if (analysis.dynamic) item.crossUnresolved = true;
	} catch {
		// What it reads is unknown: every edit reports it, once.
		item.crossUnresolved = true;
	}
	if (follow) item.keepCache = true;
	else {
		item.unsafe = true;
		item.refusal = 'a formula on a page or document sheet cannot be recalculated';
	}
}
