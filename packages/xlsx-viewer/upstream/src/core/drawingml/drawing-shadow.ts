import { EMU_PER_PIXEL } from '../units/constants';
import { parseXml, type XmlElement } from '../xml/index';
import { resolveDrawingColor, type DrawingColorTheme } from './drawing-color';
import { parseDrawingEffects } from './drawing-effects';
import type { DrawingOuterShadow } from './effect-model';

/** Resolved pixel geometry shared by SVG effect painters. */
export interface DrawingSvgShadow {
	color: string;
	opacity: number;
	blur: number;
	dx: number;
	dy: number;
	/** When scaled, the axis-aligned bounds of the picture's shadow. */
	extent?: { widthPx: number; heightPx: number };
}

const RECT_ALIGNMENT = new Map<string, readonly [number, number]>([
	['tl', [0, 0]],
	['t', [0.5, 0]],
	['tr', [1, 0]],
	['l', [0, 0.5]],
	['ctr', [0.5, 0.5]],
	['r', [1, 0.5]],
	['bl', [0, 1]],
	['b', [0.5, 1]],
	['br', [1, 1]],
]);

/** Resolves the first outer shadow for a painter that accepts only shifts and blur. */
export function resolveDrawingShadow(
	effects: XmlElement | undefined,
	theme: DrawingColorTheme,
): DrawingSvgShadow | undefined {
	const effect = parseDrawingEffects(effects)?.effects.find(
		(entry) => entry.kind === 'outerShadow',
	);
	return effect?.kind === 'outerShadow' ? resolveDrawingOuterShadow(effect, theme) : undefined;
}

/** Resolves an outer shadow, including scale when the painter supplies a picture rectangle. */
export function resolveDrawingOuterShadow(
	effect: DrawingOuterShadow,
	theme: DrawingColorTheme,
	picture?: { widthPx: number; heightPx: number },
): DrawingSvgShadow | undefined {
	// Explicit malformed source geometry must not turn into a default zero shadow.
	if (effect.sourceXml) {
		const source = parseXml(effect.sourceXml).documentElement;
		for (const attribute of ['blurRad', 'dist', 'dir', 'sx', 'sy', 'kx', 'ky']) {
			const value = source.getAttribute(attribute);
			if (value !== null && !Number.isFinite(Number(value))) return undefined;
		}
	}
	if ((effect.skewXAngle ?? 0) !== 0 || (effect.skewYAngle ?? 0) !== 0) return undefined;
	const scaleX = (effect.scaleX ?? 100000) / 100000;
	const scaleY = (effect.scaleY ?? 100000) / 100000;
	const scaled = scaleX !== 1 || scaleY !== 1;
	if (
		scaled &&
		(!picture || ![scaleX, scaleY].every(Number.isFinite) || scaleX <= 0 || scaleY <= 0)
	)
		return undefined;
	const color = effect.color;
	const resolved = color && resolveDrawingColor(color, theme, { transformOrder: 'document' });
	const blur = (effect.blurRadiusEmu ?? 0) / EMU_PER_PIXEL;
	const distance = (effect.distanceEmu ?? 0) / EMU_PER_PIXEL;
	const angle = (((effect.directionAngle ?? 0) / 60000) * Math.PI) / 180;
	if (!resolved || ![blur, distance, angle].every(Number.isFinite) || blur < 0 || distance < 0)
		return undefined;
	const shadow: DrawingSvgShadow = {
		color: resolved.hex,
		opacity: resolved.alpha,
		blur,
		dx: Math.cos(angle) * distance,
		dy: Math.sin(angle) * distance,
	};
	if (scaled && picture) {
		const origin = RECT_ALIGNMENT.get(effect.alignment ?? 'b');
		if (!origin) return undefined;
		const [x, y] = origin;
		const widthPx = picture.widthPx * scaleX;
		const heightPx = picture.heightPx * scaleY;
		if (!Number.isFinite(widthPx + heightPx) || widthPx <= 0 || heightPx <= 0) return undefined;
		shadow.dx += x * (picture.widthPx - widthPx);
		shadow.dy += y * (picture.heightPx - heightPx);
		shadow.extent = { widthPx, heightPx };
	}
	return shadow;
}

export function resolveDrawingShadowXml(
	xml: string | undefined,
	theme: DrawingColorTheme,
): DrawingSvgShadow | undefined {
	return xml ? resolveDrawingShadow(parseXml(xml).documentElement, theme) : undefined;
}

/** Extracted from PowerPoint's gallery effect painter; callers provide existing formatters. */
export function svgDropShadowElement(
	s: DrawingSvgShadow,
	format: { number(value: number): string; color(value: string, fallback: string): string },
): string {
	const num = format.number;
	return `<feDropShadow dx="${num(s.dx)}" dy="${num(s.dy)}" stdDeviation="${num(s.blur / 2)}" flood-color="${format.color(s.color, '#000000')}" flood-opacity="${num(s.opacity)}" result="shadow"/>`;
}
