// Shape gallery thumbnails: a preset's outline on an 18 x 18 grid, cached per preset. The preset
// geometry is passed in, so a product that loads it on demand (Excel) keeps it off its first screen.

export const SHAPE_THUMB_VIEW_BOX = '-1 -1 20 20';

/** The part of the preset geometry a thumbnail needs (`evaluatePresetShape`). */
export type PresetShapeOutline = (
	preset: string,
	width: number,
	height: number,
) => { svgPath: string } | undefined;

const paths = new Map<string, string>();

/** The outline of `preset` as SVG path data on the {@link SHAPE_THUMB_VIEW_BOX} grid. */
export function shapeThumbnailPathWith(evaluate: PresetShapeOutline, preset: string): string {
	const cached = paths.get(preset);
	if (cached !== undefined) return cached;
	const path = evaluate(preset, 18, 18)?.svgPath ?? '';
	paths.set(preset, path);
	return path;
}
