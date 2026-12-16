import {
	CHART_STYLE_PARTS,
	resolveChartStyleDefinition,
	type ChartStyleEntry,
	type ChartStylePart,
	type ResolvedChartStyleEntry,
} from '../style-definition';
import { resolveDrawingColor } from '../../drawingml/drawing-color';
import { drawingColorCss } from '../../drawingml/drawing-color-css';
import { EMU_PER_PIXEL, EMU_PER_POINT } from '../../units/constants';
import type { ChartSummary, ChartThemePalette } from './summary';
import { chartColorScheme } from './chart-colors';
import { resolveChartGradient, type ChartGradientFill } from '../gradient-definition';
import { resolveDrawingShadowXml, type DrawingSvgShadow } from '../../drawingml/drawing-shadow';
import { builtInChartTextStyle, effectiveBuiltInChartStyle } from '../built-in-text-style';
import { inheritChartText } from '../text-inheritance';
import type { DrawingFill } from '../../drawingml/types';
import type { ChartPicturePaint } from './chart-picture-paint';

export interface ChartAppearanceEntry extends ResolvedChartStyleEntry {
	textShadow?: DrawingSvgShadow;
	textShadowFilter?: string;
	gradient?: ChartGradientFill;
	/** A picture fill of the element (chart area, plot area, title, legend). */
	picture?: ChartPicturePaint;
	typeface?: string;
	axisVisible?: boolean;
	labelsVisible?: boolean;
}
export type ChartAppearance = Partial<Record<ChartStylePart, ChartAppearanceEntry>>;
export const chartPointsToPixels = (points: number): number =>
	(points * EMU_PER_POINT) / EMU_PER_PIXEL;

export function chartTypeface(
	entry: Pick<ChartStyleEntry, 'typeface' | 'fontRef'>,
	theme: ChartThemePalette,
): string | undefined {
	const name = entry.typeface;
	if (name?.startsWith('+mj-')) return theme.majorFont;
	if (name?.startsWith('+mn-')) return theme.minorFont;
	return (
		name ??
		(entry.fontRef?.index === 'major'
			? theme.majorFont
			: entry.fontRef?.index === 'minor'
				? theme.minorFont
				: undefined)
	);
}

/** Direct properties override native style defaults; theme fonts and colors remain live. */
export function chartAppearance(
	chart: ChartSummary,
	theme: ChartThemePalette,
	picture?: (fill: DrawingFill) => ChartPicturePaint | undefined,
): ChartAppearance | undefined {
	const defaults = builtInChartTextStyle(effectiveBuiltInChartStyle(chart.formatting));
	const entries: Record<string, ChartStyleEntry> = {};
	for (const part of CHART_STYLE_PARTS) {
		const base = chart.styleDefinition?.entries[part];
		const direct = chart.formatting?.entries[part];
		if (!defaults[part] && !base && !direct) continue;
		const entry: ChartStyleEntry = {
			...inheritChartText(
				part,
				{ ...defaults[part], ...base, sourceXml: base?.sourceXml ?? '' },
				defaults[part],
				chart.formatting?.textDefaults,
			),
			...direct,
			sourceXml: direct?.sourceXml ?? base?.sourceXml ?? '',
		};
		if (base?.line || direct?.line) entry.line = { ...base?.line, ...direct?.line };
		entries[part] = entry;
	}
	const scheme = chartColorScheme(theme) as unknown as Readonly<Record<string, string>>;
	// Own slots only, so a `schemeClr` named `constructor` is an unknown colour.
	const schemeColor = (name: string) => (Object.hasOwn(scheme, name) ? scheme[name] : undefined);
	const resolve = (color: Parameters<typeof resolveDrawingColor>[0]) =>
		resolveDrawingColor(
			color,
			{ scheme: schemeColor },
			{ hslRounding: 'halfDown', transformOrder: 'document' },
		);
	const out: ChartAppearance =
		resolveChartStyleDefinition({ entries, sourceXml: '' }, (color) =>
			drawingColorCss(resolve(color)),
		) ?? {};
	for (const part of CHART_STYLE_PARTS) {
		const entry = entries[part];
		if (!entry) continue;
		const family = chartTypeface(entry, theme);
		const shadow = resolveDrawingShadowXml(entry.textEffectsXml, { scheme: schemeColor });
		if (shadow) (out[part] ??= {}).textShadow = shadow;
		if (family) (out[part] ??= {}).typeface = family;
		if (entry.axisVisible !== undefined) (out[part] ??= {}).axisVisible = entry.axisVisible;
		if (entry.labelsVisible !== undefined) (out[part] ??= {}).labelsVisible = entry.labelsVisible;
		if (entry.line?.widthEmu === 0) (out[part] ??= {}).lineWidth = 0;
		if (entry.fill?.kind === 'gradient') {
			(out[part] ??= {}).gradient = resolveChartGradient(entry.fill, resolve);
		}
		const paint = entry.fill?.kind === 'picture' ? picture?.(entry.fill) : undefined;
		if (paint) (out[part] ??= {}).picture = paint;
	}
	return out;
}
