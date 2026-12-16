import { loadedXlsxGeometryKit } from '../geometry-engine';
import type { ImageObject } from '../model';

/**
 * The picture's preset outline in grid pixels. Rectangles use the normal box painter, and so does a
 * shaped picture met before the shape geometry has loaded (`onXlsxGeometryEngine` repaints).
 */
export function pictureFramePath(
	picture: ImageObject,
	width: number,
	height: number,
): string | undefined {
	if (!picture.geometry || picture.geometry === 'rect') return undefined;
	return (
		loadedXlsxGeometryKit()
			?.evaluatePresetShape(picture.geometry, width, height, picture.adjustments)
			?.paths.map(({ d }) => d)
			.join(' ') || undefined
	);
}
