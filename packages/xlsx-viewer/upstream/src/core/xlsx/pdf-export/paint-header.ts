import { parseColor, staticPdfText, type PdfFontSet, type PdfVectorPage } from '../../pdf/write';
import type { PdfEmbeddedFont } from '../../pdf/write/pdf-embedded-font';
import type { TrueTypeFont } from '../../text/truetype/parse';
import { fontFamilyName } from '../layout/style-view';
import {
	HEADER_PICTURE_DROP,
	headerFooterVariant,
	headerPicture,
	paintHeaderPicture,
	type HeaderPicture,
} from './paint-header-picture';
import type { Font, ThemePalette } from '../model';
import {
	pageHeaderFooter,
	parseHeaderFooter,
	renderHeaderFooterRuns,
	PRINT_MARGINS,
	type HeaderFooterContext,
	type PageSetup,
	type PrintLayout,
	type Worksheet,
} from '..';

// The reference edit device's Arial descent when laying out substituted header fonts.
const CALC_ARIAL_FALLBACK_DESCENT = 0.209375;

function headerFallbackInk(
	text: ReturnType<typeof staticPdfText>,
	value: string,
	size: number,
	deviceUnit: number,
	metrics: PdfEmbeddedFont,
	ink: PdfEmbeddedFont,
) {
	// Calc keeps the reference-device advances when the requested face is unavailable for paint.
	const deviceSize = Math.round(size / deviceUnit);
	if (!deviceSize) return text;
	let cumulative = 0;
	const adjustments = [...value].slice(0, -1).map((character) => {
		const position = Math.floor(cumulative / 1000);
		cumulative += Math.floor(metrics.width(character) * 1000) * deviceSize;
		const advance = Math.floor(cumulative / 1000) - position;
		const paintWidth = ink.pdfWidth?.(character) ?? Math.floor(ink.width(character) * 1000);
		return Math.round(paintWidth - (advance * 1000) / deviceSize);
	});
	return {
		...text,
		paint(page: PdfVectorPage, x: number, y: number) {
			page.embeddedText(ink, size, x, y, value, { adjustments });
		},
	};
}

/** Whether any header or footer of the page setup shows the page count (`&N`). */
export function countsPages(setup: PageSetup): boolean {
	const bands = [setup.header, setup.footer];
	if (setup.differentFirst) bands.push(setup.firstHeader, setup.firstFooter);
	if (setup.differentOddEven) bands.push(setup.evenHeader, setup.evenFooter);
	return bands.some(
		(band) =>
			!!band &&
			Object.values(parseHeaderFooter(band).sections).some((tokens) =>
				tokens.some((token) => token.type === 'field' && token.field === 'pages'),
			),
	);
}

export function paintPrintHeaders(
	page: PdfVectorPage,
	sheet: Worksheet,
	layout: PrintLayout,
	physicalPage: number,
	/** `pages` is the page count of the whole export, by default the sheet's. */
	context: Omit<HeaderFooterContext, 'page' | 'pages' | 'sheet'> & { pages?: number },
	fonts: PdfFontSet,
	warn: (message: string) => void,
	calcProfile = false,
	firstNumber?: number,
	workbookFont?: { font: Font; theme: ThemePalette },
	packageParts?: ReadonlyMap<string, Uint8Array>,
	metafiles?: import('./metafile-pictures').WorksheetMetafiles,
): number {
	const setup = sheet.pageSetup ?? {};
	const number =
		(firstNumber ?? (calcProfile ? setup.firstPageNumber || 1 : (setup.firstPageNumber ?? 1))) +
		physicalPage -
		1;
	const bands = pageHeaderFooter(setup, physicalPage, number);
	const variant = headerFooterVariant(setup, physicalPage, number);
	const alignMargins = setup.alignWithMargins === false ? PRINT_MARGINS : layout.margins;
	const zoom = setup.scaleWithDoc === false ? 1 : layout.scale;
	const scale = (96 / 72) * zoom;
	// Excel and Calc print header text in the Normal style's font unless a code sets another.
	const defaultSize = workbookFont?.font.size ?? (calcProfile ? 10 : 11);
	const defaultFamily =
		workbookFont && (workbookFont.font.name || (!calcProfile && workbookFont.font.scheme))
			? fontFamilyName(workbookFont.font, workbookFont.theme)
			: calcProfile
				? 'Arial'
				: 'Calibri';
	const twips = 15;
	const deviceUnit = zoom / twips;
	const lineMetricsFor = (face: TrueTypeFont | undefined, size: number) => ({
		ascent: face
			? Math.round((face.ascent / face.unitsPerEm) * (size / deviceUnit)) * deviceUnit
			: size * 0.905,
		descent: face
			? Math.floor((-face.descent / face.unitsPerEm) * (size / deviceUnit)) * deviceUnit
			: size * 0.212,
	});
	const defaultFace =
		calcProfile && fonts.has(defaultFamily)
			? fonts.pick(defaultFamily, !!workbookFont?.font.bold, !!workbookFont?.font.italic, '')
			: undefined;
	const minimumLine = defaultFace && lineMetricsFor(defaultFace.font, defaultSize * scale);
	// Calc's header engine works in whole twips and measures from inclusive sheet edges.
	const physicalTwips = (pixels: number) => Math.round(pixels * twips);
	const atZoom = (position: number) => Math.floor(position / zoom + 1e-9);
	const near = (margin: number) => atZoom(physicalTwips(margin * 96)) * deviceUnit;
	const far = (extent: number, margin: number) =>
		atZoom(physicalTwips(extent) - physicalTwips(margin * 96) - 1);
	const left = calcProfile ? near(alignMargins.left) : alignMargins.left * 96;
	const right = calcProfile
		? (far(layout.paperWidth, alignMargins.right) + 1) * deviceUnit
		: layout.paperWidth - alignMargins.right * 96;
	const headerTop = calcProfile ? near(layout.margins.header) : layout.margins.header * 96;
	const footerBottom = calcProfile
		? (far(layout.paperHeight, layout.margins.footer) - 1) * deviceUnit
		: layout.paperHeight - layout.margins.footer * 96;
	const clip = calcProfile && !!(bands.header || bands.footer);
	if (clip) {
		page.save();
		page.rect(left, 0, Math.max(0, right - left), layout.paperHeight);
		page.op('W n');
	}
	let bodyInset = 0;
	for (const kind of ['header', 'footer'] as const) {
		if (!bands[kind]) continue;
		const { sections } = renderHeaderFooterRuns(
			bands[kind],
			{
				...context,
				page: number,
				pages: context.pages ?? Math.max(1, layout.pages.length),
				sheet: sheet.name,
			},
			{ separateFields: calcProfile },
		);
		for (const alignment of ['left', 'center', 'right'] as const) {
			const lines: {
				text: ReturnType<typeof staticPdfText> | undefined;
				picture?: HeaderPicture;
				width: number;
				advance: number;
				color: string;
				size: number;
				ascent: number;
				descent: number;
				shift: number;
				decoration: boolean;
			}[][] = [[]];
			for (const run of sections[alignment]) {
				if (run.picture && !calcProfile) {
					const picture = headerPicture(
						sheet.headerFooterImages,
						packageParts,
						kind,
						alignment,
						variant,
						zoom,
						metafiles,
					);
					if (!picture) warn('A header or footer picture was left out.');
					else {
						const line = lines.at(-1)!;
						const preceding = line.at(-1);
						// The extra width after text is about 0.13 em on Excel's print device.
						if (preceding?.text) picture.width += preceding.size * 0.13;
						line.push({
							text: undefined,
							picture,
							width: picture.width,
							advance: picture.width,
							color: '#000000',
							size: 0,
							ascent: 0,
							descent: 0,
							shift: 0,
							decoration: false,
						});
					}
					continue;
				}
				if (run.picture) warn('A header or footer picture was left out.');
				const { style } = run;
				const script = style.superscript || style.subscript;
				const size = (style.size ?? defaultSize) * scale * (script ? 0.7 : 1);
				const missingFace = calcProfile && style.font !== undefined && !fonts.has(style.font);
				const family = missingFace ? defaultFamily : (style.font ?? defaultFamily);
				const bold = style.bold ?? (calcProfile && !!workbookFont?.font.bold);
				const italic = style.italic ?? (calcProfile && !!workbookFont?.font.italic);
				const metrics = calcProfile && fonts.has(family) && fonts.pick(family, bold, italic, '');
				const { ascent, descent: measuredDescent } = lineMetricsFor(
					metrics ? metrics.font : undefined,
					size,
				);
				const descent =
					missingFace && metrics && metrics.family.toLowerCase() === 'arial'
						? Math.round((size * CALC_ARIAL_FALLBACK_DESCENT) / deviceUnit) * deviceUnit
						: measuredDescent;
				const parts = run.text.split(/\r\n|\r|\n/);
				for (const [index, value] of parts.entries()) {
					if (index) lines.push([]);
					if (!value && !run.picture) continue;
					let text = value
						? staticPdfText(
								value,
								{
									family,
									size,
									bold,
									italic,
									...(calcProfile && {
										glyphPositionUnit: deviceUnit,
										roundGlyphPositions:
											zoom === 1 && style.font ? 'truncateFontAdvances' : 'truncateCumulative',
									}),
								},
								fonts,
							)
						: undefined;
					if (text && missingFace && metrics && fonts.has('DejaVu Sans')) {
						const ink = fonts.pick('DejaVu Sans', bold, italic, value);
						if (ink?.family.toLowerCase() === 'dejavu sans')
							text = headerFallbackInk(text, value, size, deviceUnit, metrics, ink);
					}
					if (text?.missingGlyphs) warn('Some header or footer characters have no available font.');
					const advance =
						metrics && metrics.covers(value)
							? ([...value].reduce((sum, char) => sum + Math.floor(metrics.width(char) * 1000), 0) *
									size) /
								1000
							: (text?.width ?? 0);
					lines.at(-1)!.push({
						text,
						width: text?.width ?? 0,
						advance,
						color: style.color ?? '#000000',
						size,
						ascent,
						descent,
						shift: style.superscript ? -size / 3 : style.subscript ? size / 4 : 0,
						decoration: !!(style.underline || style.doubleUnderline),
					});
				}
			}
			const lineMetrics = lines.map((line) => {
				const textRuns = line.filter((run) => !run.picture);
				const nominal = Math.max(defaultSize * scale, ...textRuns.map((run) => run.size));
				const pictureHeight = Math.max(0, ...line.map((run) => run.picture?.height ?? 0));
				if (pictureHeight) {
					// A picture alone sets the line; beside text its bottom drops below the baseline.
					const drop = textRuns.length ? HEADER_PICTURE_DROP * nominal : 0;
					const ascent = Math.max(pictureHeight, textRuns.length ? nominal * 0.96 : 0);
					const descent = textRuns.length ? Math.max(drop, nominal * 0.24) : 0;
					return { nominal, height: ascent + descent, ascent, drop };
				}
				if (!calcProfile || !line.length)
					return { nominal, height: nominal * 1.2, ascent: nominal * 0.96, drop: 0 };
				const ascent = Math.max(...line.map((run) => run.ascent));
				const descent = Math.max(...line.map((run) => run.descent));
				const height = ascent + descent;
				// A Calc header line retains the default font's height when shorter glyphs are used.
				const extra = minimumLine
					? Math.max(0, minimumLine.ascent + minimumLine.descent - height)
					: 0;
				const top = Math.floor(extra / (2 * deviceUnit) + 1e-9) * deviceUnit;
				return { nominal, height: height + extra, ascent: ascent + top, drop: 0 };
			});
			const contentHeight = lineMetrics.reduce((total, line) => total + line.height, 0);
			if (calcProfile && kind === 'header' && lines.some((line) => line.length)) {
				const nominalHeight = lineMetrics.reduce((total, line) => total + line.nominal, 0);
				// Calc preserves the imported distance from the header to the sheet body.
				if ((layout.margins.top - layout.margins.header) * 96 >= nominalHeight)
					bodyInset = Math.max(bodyInset, contentHeight - nominalHeight);
			}
			let top = kind === 'header' ? headerTop : footerBottom - contentHeight;
			for (const [index, line] of lines.entries()) {
				const width = line.reduce((total, run) => total + run.width, 0);
				let x =
					alignment === 'center'
						? (left + right - width) / 2
						: alignment === 'right'
							? right - width
							: left;
				if (calcProfile) x = Math.round(x / deviceUnit) * deviceUnit;
				const metrics = lineMetrics[index]!;
				for (const run of line) {
					if (run.picture) {
						const bottom = top + metrics.ascent + metrics.drop;
						paintHeaderPicture(page, run.picture, x, bottom - run.picture.height);
						x += run.advance;
						continue;
					}
					if (!run.text) continue;
					const color = parseColor(run.color);
					page.fillColor(color?.r ?? 0, color?.g ?? 0, color?.b ?? 0);
					const y = top + metrics.ascent + run.shift;
					const pen = calcProfile ? Math.round(x / deviceUnit) * deviceUnit : x;
					run.text.paint(page, pen, y);
					if (run.decoration) {
						page.rect(pen, y + run.size * 0.1, run.text.width, run.size * 0.06);
						page.op('f');
					}
					x += run.advance;
				}
				top += metrics.height;
			}
		}
	}
	if (clip) page.restore();
	return bodyInset;
}
