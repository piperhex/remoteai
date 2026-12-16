import { fit, textWidth, type text } from './chart-svg-util';

export const CHART_FONT_FAMILY = 'Calibri, Carlito, Arial, sans-serif';
type TextAttributes = NonNullable<Parameters<typeof text>[3]>;
type MeasureChartText = (content: string, font: string) => number;

export interface ChartSvgOptions {
	/** Use the Calc print profile's chart geometry and paint defaults. */
	calcPrint?: boolean;
	/**
	 * The author's alt text for the chart's frame (`cNvPr/@descr`, `wp:docPr/@descr`). It becomes the
	 * SVG's accessible name, ahead of the chart's visible title (`chartAccessibleName`).
	 */
	altText?: string;
	/** Localized host caption for the approximate-map report code; omitted, metadata alone reports it. */
	mapApproximationLabel?: string;
	/** Font inherited by unstyled chart text. */
	defaultFontFamily?: string;
	/** Use PowerPoint's print spacing and paint defaults for supported chart layouts. */
	powerpointPrint?: { measureText?: MeasureChartText };
	/** Use Word's automatic axis-title margins. */
	wordAxisTitleLayout?: true;
	/** Use Word's shallow 3-D pie projection and automatic plot margins. */
	wordPieLayout?: true;
	/** The host's localized number format for the workbook's built-in short date (ID 14). */
	shortDateFormat?: string;
	/** Host width in CSS pixels for the painter's exact CSS font. Core never accesses a DOM. */
	measureText?: MeasureChartText;
	/** Legend measurement from the print font, when the axes use separate layout metrics. */
	measureLegendText?: MeasureChartText;
	/** Natural font ascent/descent in CSS pixels, when the host has vertical metrics. */
	measureFont?: (font: string) => { ascent: number; descent: number } | undefined;
	/** Vertical metrics of the actual print face when it differs from the chart layout font. */
	measurePrintFont?: ChartSvgOptions['measureFont'];
}

function cssFont(attrs: TextAttributes, options: ChartSvgOptions): string {
	return `${attrs.italic ? 'italic' : 'normal'} ${attrs.weight ?? 'normal'} ${attrs.size ?? 10}px ${attrs.family ?? options.defaultFontFamily ?? CHART_FONT_FAMILY}`;
}

/** Read the font shorthand generated for the painter's measurement callbacks. */
export function chartFontSpec(font: string) {
	const match = /^(normal|italic) (normal|bold) ([0-9.]+)px (.+)$/u.exec(font);
	return match?.[4]
		? {
				family: match[4],
				sizePx: Number(match[3]),
				bold: match[2] === 'bold',
				italic: match[1] === 'italic',
			}
		: undefined;
}

export function chartFontMetrics(
	attrs: TextAttributes,
	options: ChartSvgOptions,
): { ascent: number; descent: number } | undefined {
	const metrics = options.measureFont?.(cssFont(attrs, options));
	return metrics &&
		Number.isFinite(metrics.ascent) &&
		Number.isFinite(metrics.descent) &&
		metrics.ascent >= 0 &&
		metrics.descent >= 0 &&
		metrics.ascent + metrics.descent > 0
		? metrics
		: undefined;
}

/** Use the same family, size and emphasis for measurement and SVG painting. */
export function chartTextWidth(
	content: string,
	attrs: TextAttributes,
	options: ChartSvgOptions,
): number {
	const width = options.measureText?.(content, cssFont(attrs, options));
	return width !== undefined && Number.isFinite(width) && width >= 0
		? width
		: textWidth(content, attrs.size);
}

/** Fit whole Unicode code points with host metrics when available. */
export function fitChartText(
	content: string,
	maxWidth: number,
	attrs: TextAttributes,
	options: ChartSvgOptions,
): string {
	if (!options.measureText) return fit(content, maxWidth, attrs.size);
	if (chartTextWidth(content, attrs, options) <= maxWidth) return content;
	const points = [...content];
	let low = 0;
	let high = points.length;
	while (low < high) {
		const mid = Math.ceil((low + high) / 2);
		if (chartTextWidth(`${points.slice(0, mid).join('')}…`, attrs, options) <= maxWidth) low = mid;
		else high = mid - 1;
	}
	return `${points.slice(0, low).join('')}…`;
}
