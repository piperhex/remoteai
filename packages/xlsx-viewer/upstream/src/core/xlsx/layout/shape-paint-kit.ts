// The painters of shape effects (glow, soft edges, inner shadow, reflection) and of gradient,
// pattern and picture fills. Loaded on demand by `shape-paint-engine.ts`, only where shapes are
// drawn: a workbook that is read, edited or saved without being shown never downloads them.
import { registerEngineKit } from '../engine-registry';
import { shapePaintEngineState } from '../engine-state';
import { paintShapeEffects } from './shape-effects';
import { shapeGradientPaint } from './shape-gradient';
import { shapePatternPaint } from './shape-pattern';
import { shapePicturePaint } from './shape-picture-fill';
import { pictureStyleSvg } from './picture-style';

export const XLSX_SHAPE_PAINT_KIT = {
	paintShapeEffects,
	pictureStyleSvg,
	shapeGradientPaint,
	shapePatternPaint,
	shapePicturePaint,
};

export type XlsxShapePaintKit = typeof XLSX_SHAPE_PAINT_KIT;

registerEngineKit(shapePaintEngineState, XLSX_SHAPE_PAINT_KIT);
