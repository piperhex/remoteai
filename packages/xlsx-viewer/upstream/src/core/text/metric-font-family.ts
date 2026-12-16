import { buildFontFamilyString } from './font-substitution';
export const METRIC_FONT_SUBSTITUTES: Record<string, { fallbacks: string[]; generic: string }> = {
	calibri: { fallbacks: ['Carlito'], generic: 'sans-serif' },
	'calibri light': { fallbacks: ['Carlito'], generic: 'sans-serif' },
	cambria: { fallbacks: ['Caladea'], generic: 'serif' },
	// Aptos, the Microsoft 365 default, has Calibri-close metrics; Carlito is the closest measured
	// clone (see `webfonts/metric-clones.ts`, which requests the same family).
	aptos: { fallbacks: ['Carlito'], generic: 'sans-serif' },
	'aptos display': { fallbacks: ['Carlito'], generic: 'sans-serif' },
	'aptos narrow': { fallbacks: ['Carlito'], generic: 'sans-serif' },
	'aptos serif': { fallbacks: ['Caladea'], generic: 'serif' },
	arial: { fallbacks: ['Arimo', 'Liberation Sans'], generic: 'sans-serif' },
	'arial narrow': { fallbacks: ['Liberation Sans Narrow'], generic: 'sans-serif' },
	helvetica: { fallbacks: ['Arimo', 'Liberation Sans'], generic: 'sans-serif' },
	'times new roman': { fallbacks: ['Tinos', 'Liberation Serif'], generic: 'serif' },
	times: { fallbacks: ['Tinos', 'Liberation Serif'], generic: 'serif' },
	'courier new': { fallbacks: ['Cousine', 'Liberation Mono'], generic: 'monospace' },
	courier: { fallbacks: ['Cousine', 'Liberation Mono'], generic: 'monospace' },
	georgia: { fallbacks: ['Gelasio'], generic: 'serif' },
	consolas: { fallbacks: ['Inconsolata'], generic: 'monospace' },
};

/** Metric-compatible policy used where stable pagination is required. */
export function metricFontFamily(
	name: string,
	fallback?: { alternate?: string; generic?: string },
	/** Faces tried after the metric clones and before the generic family. */
	substitutes: readonly string[] = [],
): string {
	const key = name.trim();
	const known = Object.hasOwn(METRIC_FONT_SUBSTITUTES, key.toLowerCase())
		? METRIC_FONT_SUBSTITUTES[key.toLowerCase()]
		: undefined;
	const alternate = fallback?.alternate;
	const alternateMetrics = alternate
		? Object.hasOwn(METRIC_FONT_SUBSTITUTES, alternate.toLowerCase())
			? METRIC_FONT_SUBSTITUTES[alternate.toLowerCase()]
			: undefined
		: undefined;
	return buildFontFamilyString(key, [
		...(alternate ? [alternate] : []),
		...(known?.fallbacks ?? []),
		...(alternateMetrics?.fallbacks ?? []),
		...substitutes,
		fallback?.generic ?? known?.generic ?? alternateMetrics?.generic ?? 'sans-serif',
	]);
}
