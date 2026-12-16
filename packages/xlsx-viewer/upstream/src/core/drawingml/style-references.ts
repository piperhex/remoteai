// The style-matrix references of a shape's style element (`a:lnRef`, `a:fillRef`, `a:effectRef`,
// `a:fontRef`), as the SmartArt and chart drawing readers keep them. Moved from the diagram
// definitions reader so a chart's drawing can read them without loading the SmartArt engine.
import type { DiagramStyleLabel, DiagramStyleRef } from '../diagram/types';
import { NS, first, type XmlElement } from './dom';
import { parseDrawingColorIn } from './drawing-color';

function styleRef(element: XmlElement | undefined): DiagramStyleRef | undefined {
	if (!element) return undefined;
	const raw = element.getAttribute('idx');
	const ref: DiagramStyleRef = {};
	if (element.localName === 'fontRef') {
		if (raw) ref.fontIndex = raw;
	} else {
		const index = Number.parseInt(raw ?? '', 10);
		if (Number.isFinite(index)) ref.index = index;
	}
	const color = parseDrawingColorIn(element);
	if (color) ref.color = color;
	return ref;
}

/** The four style-matrix references of a `dgm:style` / `dsp:style` element. */
export function parseStyleReferences(
	style: XmlElement | undefined,
): Pick<DiagramStyleLabel, 'line' | 'fill' | 'effect' | 'font'> {
	const refs: Pick<DiagramStyleLabel, 'line' | 'fill' | 'effect' | 'font'> = {};
	const line = styleRef(first(style, 'lnRef', NS.a));
	const fill = styleRef(first(style, 'fillRef', NS.a));
	const effect = styleRef(first(style, 'effectRef', NS.a));
	const font = styleRef(first(style, 'fontRef', NS.a));
	if (line) refs.line = line;
	if (fill) refs.fill = fill;
	if (effect) refs.effect = effect;
	if (font) refs.font = font;
	return refs;
}
