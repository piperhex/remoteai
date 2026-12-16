import { buildXml } from '../../xml/index';
import { readEquationFallback } from '../read/shape';
import {
	parseShapeEquation,
	readEquationParagraphs,
	replaceShapeEquation,
	shapeEquationTargets,
	type ShapeEquation,
} from '../shape-equations';
import { type EditContext, sheetDrawingAt } from './context';
import { groupElement } from './group-tree';
import { xmlSiblings } from './group-order';
import { editDrawings, isWorksheetShape } from './native-shapes';

/** Kept anchors own the whole group XML. After ungroup or regroup, the leaf
 * owns its own source. Newly authored equations can be edited in the model. */
export function setShapeEquation(
	ctx: EditContext,
	sheet: number,
	index: number,
	equation: number,
	value: Required<ShapeEquation>,
): boolean {
	const drawing = sheetDrawingAt(ctx.workbook, sheet, index);
	if (!isWorksheetShape(drawing)) return false;
	const target = shapeEquationTargets(drawing.shape)[equation];
	if (!target?.equation.omml) return false;
	const { shape, path, local, equation: current } = target;
	if (current.omml === value.omml && current.fallback === value.fallback) return true;
	parseShapeEquation(value);
	const source = drawing.sourceXml ?? shape.sourceShapeXml;
	if (!source) {
		editDrawings(ctx, sheet, 'Edit Equation', () => Object.assign(current, value));
		return true;
	}
	const leaf =
		drawing.sourceXml && path.length
			? xmlSiblings(groupElement(source), drawing.shape, path)?.[path.at(-1)!]?.element
			: source;
	if (!leaf) return false;
	const changed = replaceShapeEquation(leaf, local, value);
	if (!changed) return false;
	const next = readEquationParagraphs(changed.choice, changed.fallback);
	if (!next) return false;
	const fallback = readEquationFallback(changed.fallback);
	const xml = buildXml(changed.doc);
	editDrawings(ctx, sheet, 'Edit Equation', () => {
		if (drawing.sourceXml) drawing.sourceXml = xml;
		else shape.sourceShapeXml = xml;
		shape.equationParagraphs = next;
		if (fallback) shape.equationFallbackText = fallback;
		else delete shape.equationFallbackText;
	});
	return true;
}
