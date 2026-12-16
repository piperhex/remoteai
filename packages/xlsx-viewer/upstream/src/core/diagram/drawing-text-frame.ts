import { isFiniteNumber } from '../units/finite';
import type { DiagramShapeView } from './drawing-view';

/** The inset content box of a cached SmartArt label in diagram coordinates. */
export function drawingShapeTextFrame(shape: DiagramShapeView) {
	const { textFrameX, textFrameY, textFrameWidth, textFrameHeight } = shape;
	const authored =
		isFiniteNumber(textFrameX) &&
		isFiniteNumber(textFrameY) &&
		isFiniteNumber(textFrameWidth) &&
		isFiniteNumber(textFrameHeight) &&
		textFrameWidth > 0 &&
		textFrameHeight > 0;
	const left = shape.textInsetLeft ?? 0;
	const top = shape.textInsetTop ?? 0;
	return {
		authored,
		x: (authored ? textFrameX : shape.x) + left,
		y: (authored ? textFrameY : shape.y) + top,
		width: Math.max(
			1,
			(authored ? textFrameWidth : shape.width) - left - (shape.textInsetRight ?? 0),
		),
		height: Math.max(
			1,
			(authored ? textFrameHeight : shape.height) - top - (shape.textInsetBottom ?? 0),
		),
	};
}
