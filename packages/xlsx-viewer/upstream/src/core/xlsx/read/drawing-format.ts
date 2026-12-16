import { parseDrawingEffects } from '../../drawingml/drawing-effects';
import type { DrawingEffect, DrawingOuterShadow } from '../../drawingml/effect-model';
import { NS, first, type XmlElement } from '../../xml/index';

/** Effects a painter draws, without their source XML (the drawing XML is kept verbatim). */
const PAINTED = new Set(['outerShadow', 'innerShadow', 'glow', 'softEdge', 'reflection']);

/**
 * The view copy of an `a:effectLst`: its outer shadow (kept separately for the shadow edits) and
 * every effect the worksheet painter draws, in authored order.
 */
export function readDrawingEffectView(
	props: XmlElement | undefined,
): { shadow?: DrawingOuterShadow; effects: DrawingEffect[] } | undefined {
	const list = parseDrawingEffects(first(props, 'effectLst', NS.a));
	if (!list) return undefined;
	const shadow = list.effects.find((effect) => effect.kind === 'outerShadow');
	const effects = list.effects.flatMap((effect) => {
		if (!PAINTED.has(effect.kind) || effect.kind === 'unsupported') return [];
		const { sourceXml: _xml, ...view } = effect;
		return [view as DrawingEffect];
	});
	return { ...(shadow && { shadow }), effects };
}
