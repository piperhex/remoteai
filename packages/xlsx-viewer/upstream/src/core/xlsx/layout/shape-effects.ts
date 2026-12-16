// The `a:effectLst` effects of a worksheet shape other than its outer shadow (drawn by
// `shape-view.ts`): glow, soft edges and inner shadow through the shared shape effect filter, and
// the reflection through the shared reflection painter, the same code Word's shapes use.
import type { DrawingEffect, DrawingReflection } from '../../drawingml/effect-model';
import { appendShapeEffectFilter } from '../../drawingml/shape-effect-filter';
import { appendShapeReflection } from '../../drawingml/shape-reflection';
import { createSvg, SVG_NAMESPACE } from '../../drawingml/svg-elements';
import { buildXml, elements, parseXml, type XmlElement } from '../../xml/index';
import { drawingSchemeColors } from '../drawing-theme';
import type { ThemePalette } from '../model';

const FILTERED = new Set<DrawingEffect['kind']>(['glow', 'softEdge', 'innerShadow']);

/** An effect with its lengths at the drawing scale (the shared painters read EMU at 100%). */
function scaled<T extends DrawingEffect>(effect: T, scale: number): T {
	if (scale === 1) return effect;
	const copy: Record<string, unknown> = { ...effect };
	for (const key of ['radiusEmu', 'blurRadiusEmu', 'distanceEmu'])
		if (typeof copy[key] === 'number') copy[key] = (copy[key] as number) * scale;
	return copy as T;
}

const serialize = (nodes: readonly XmlElement[]) => nodes.map((node) => buildXml(node)).join('');

/**
 * Wraps `content` (a shape drawn into `box`) in its glow, soft-edge and inner-shadow filter and
 * adds its reflection beneath it. Definitions go to `defs`; returns the markup to draw.
 */
export function paintShapeEffects(
	content: string,
	box: { x: number; y: number; w: number; h: number },
	effects: readonly DrawingEffect[],
	id: string,
	scale: number,
	theme: ThemePalette | undefined,
	defs: string[],
	includeOuterShadow = false,
): string {
	const filtered = effects.filter(
		(effect) => FILTERED.has(effect.kind) || (includeOuterShadow && effect.kind === 'outerShadow'),
	);
	const reflection = effects.find(
		(effect): effect is DrawingReflection => effect.kind === 'reflection',
	);
	if (!filtered.length && !reflection) return content;
	const scheme = drawingSchemeColors(theme);
	const colors = { scheme: (name: string) => scheme[name] };
	let markup = content;
	const filterDefs = createSvg();
	const filterId = `${id}fx`;
	if (
		appendShapeEffectFilter(
			filterDefs,
			filterId,
			{ effects: filtered.map((effect) => scaled(effect, scale)) },
			colors,
		)
	) {
		defs.push(serialize(elements(filterDefs)));
		markup = `<g filter="url(#${filterId})">${markup}</g>`;
	}
	if (!reflection) return markup;
	// The reflection is laid out from the shape's own origin: draw it in box coordinates.
	const doc = parseXml(
		`<svg xmlns="${SVG_NAMESPACE}"><defs/><g transform="translate(${box.x} ${box.y})"><g transform="translate(${-box.x} ${-box.y})">${markup}</g></g></svg>`,
	);
	const [reflectionDefs, holder] = elements(doc.documentElement);
	const shape = holder && elements(holder)[0];
	if (!reflectionDefs || !holder || !shape) return markup;
	appendShapeReflection(reflectionDefs, shape, `${id}rf`, box.w, box.h, scaled(reflection, scale));
	defs.push(serialize(elements(reflectionDefs)));
	return buildXml(holder);
}
