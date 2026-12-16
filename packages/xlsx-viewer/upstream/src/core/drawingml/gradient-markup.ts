import { isAllowedResourceUrl } from '../opc/safe-resource-url';
import { escapeXmlAttr as esc } from '../opc/signature/xml-utils';
import { finiteNumberText as num } from '../units/finite';
import type { ChartSvgGradientDef } from './gradient-definition';

/** Shared serialization for standalone chart SVGs and Office gallery previews. */
export function chartGradientMarkup(def: ChartSvgGradientDef): string {
	if (def.kind === 'rectPath') {
		const href = def.href;
		const image = isAllowedResourceUrl(href, { kind: 'image' })
			? `<image href="${esc(href)}" width="1" height="1" preserveAspectRatio="none"/>`
			: '';
		return `<pattern id="${esc(def.id)}" patternUnits="objectBoundingBox" patternContentUnits="objectBoundingBox" width="1" height="1">${image}</pattern>`;
	}
	const geometry =
		def.kind === 'linearGradient'
			? `${def.gradientUnits === 'userSpaceOnUse' ? 'gradientUnits="userSpaceOnUse" ' : ''}x1="${num(def.x1)}" y1="${num(def.y1)}" x2="${num(def.x2)}" y2="${num(def.y2)}"`
			: `cx="${num(def.cx)}" cy="${num(def.cy)}" r="${num(def.r)}"`;
	const stops = def.stops
		.map(
			(stop) =>
				`<stop offset="${num(stop.offset)}" stop-color="${esc(stop.color)}" stop-opacity="${num(stop.opacity ?? 1, 1)}"/>`,
		)
		.join('');
	const transform =
		def.kind === 'radialGradient' && def.gradientTransform
			? ` gradientTransform="${esc(def.gradientTransform)}"`
			: '';
	const tag = def.kind === 'linearGradient' ? 'linearGradient' : 'radialGradient';
	return `<${tag} id="${esc(def.id)}" ${geometry}${transform}>${stops}</${tag}>`;
}
