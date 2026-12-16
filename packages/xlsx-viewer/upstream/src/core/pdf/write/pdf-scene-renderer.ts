import type { PdfFontSet } from './pdf-embedded-font';
import { pdfTextWidth } from './pdf-fonts';
import { primaryFamily, resolvePdfTextFont } from './pdf-drawing-font';
import { parsePath, pathOperators } from './pdf-path';
import { paintPdfImage, paintPdfPath, paintPdfText } from './pdf-drawing';
import type { PdfClip, PdfSceneItem, TextItem } from './pdf-scene-model';
import { drawSvgLayers, drawSvgSubtree } from './pdf-svg';
import type { PdfSvgNoteCode } from './pdf-svg-notes';
import { PdfTextLayerFont } from './pdf-text-layer-font';
import type { PdfVectorPage } from './pdf-vector';

export interface PdfSlideScene {
	items: readonly PdfSceneItem[];
	fonts?: PdfFontSet;
}

export interface PdfSceneDiagnostic {
	code:
		| 'fontStandard'
		| 'fontSubstituted'
		| 'unsearchableText'
		| 'drawingPartMissing'
		| PdfSvgNoteCode;
	params?: Readonly<Record<string, string>>;
}

export interface PdfSceneReport {
	diagnostics: PdfSceneDiagnostic[];
	omitted: string[];
	notes: string[];
}

/** Concatenate the clip's path in its own space and intersect the clip with it. */
function clipTo(page: PdfVectorPage, clip: PdfClip): void {
	const segments = parsePath(clip.d);
	if (!segments) return;
	const [a, b, c, d, e, f] = clip.matrix;
	const det = a * d - b * c;
	if (!segments.length || Math.abs(det) < 1e-12) {
		// An empty or degenerate clip shows nothing.
		page.rect(0, 0, 0, 0);
		page.op('W n');
		return;
	}
	page.concat(clip.matrix);
	for (const operator of pathOperators(segments)) page.op(operator);
	page.op(clip.evenOdd ? 'W* n' : 'W n');
	// Undo the clip's matrix so the item's own matrix applies from stage space.
	page.concat([d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det]);
}

/** The fonts one page paints with: the supplied set and the invisible text layer's font. */
interface PaintFonts {
	set: PdfFontSet | undefined;
	textLayer: PdfTextLayerFont;
}

/** `item` as invisible text in the glyphless text-layer font, fitted to its measured width. */
function paintTextLayer(page: PdfVectorPage, item: TextItem, font: PdfTextLayerFont): void {
	const natural = font.width(item.text) * item.size;
	const scale =
		natural > 0 && item.width > 0 ? Math.min(400, Math.max(25, (item.width / natural) * 100)) : 100;
	page.embeddedText(font, item.size, item.x, item.baseline, item.text, {
		scale,
		invisible: true,
	});
}

function paintText(
	page: PdfVectorPage,
	item: TextItem,
	fonts: PaintFonts,
	addDiagnostic: (diagnostic: PdfSceneDiagnostic) => void,
): void {
	const font = resolvePdfTextFont(item.text, item.family, item.bold, item.italic, fonts.set);
	if (!font) {
		// No font has these characters. The collector draws such text as a picture with this
		// invisible layer over it; visible text that still reaches here is not drawn.
		if (!item.invisible) addDiagnostic({ code: 'unsearchableText' });
		paintTextLayer(page, item, fonts.textLayer);
		return;
	}
	// An empty family is the default font; the message says so in the viewer's language.
	const family = primaryFamily(item.family) || '';
	if (font.kind === 'standard' && !item.invisible)
		addDiagnostic({
			code: 'fontStandard',
			params: { family, substitute: font.baseFont.split('-')[0] ?? '' },
		});
	else if (font.kind === 'embedded' && !font.named && !item.invisible)
		addDiagnostic({ code: 'fontSubstituted', params: { family, substitute: font.font.family } });
	const natural =
		(font.kind === 'embedded'
			? font.font.width(item.text)
			: pdfTextWidth(font.encoded, font.baseFont)) * item.size;
	const scale =
		natural > 0 && item.width > 0 ? Math.min(400, Math.max(25, (item.width / natural) * 100)) : 100;
	const spacing = { scale, ...(item.invisible ? { invisible: true } : {}) };
	paintPdfText(page, {
		font,
		text: item.text,
		size: item.size,
		x: item.x,
		baseline: item.baseline,
		width: item.width,
		color: item.color,
		alpha: item.alpha * item.color.a,
		spacing,
		underline: item.underline ?? false,
		strike: item.strike ?? false,
		decorationThickness: Math.max(0.5, item.size * 0.06),
	});
}

/** Renders ordered slide content in local CSS-pixel coordinates. */
export function renderPdfSlideScene(page: PdfVectorPage, scene: PdfSlideScene): PdfSceneReport {
	const diagnostics = new Map<string, PdfSceneDiagnostic>();
	const addDiagnostic = (diagnostic: PdfSceneDiagnostic) => {
		const key = JSON.stringify(diagnostic);
		if (!diagnostics.has(key)) diagnostics.set(key, diagnostic);
	};
	const omitted: string[] = [];
	const notes: string[] = [];
	const fonts = { set: scene.fonts, textLayer: scene.fonts?.textLayer ?? new PdfTextLayerFont() };
	for (const item of scene.items) {
		page.save();
		for (const clip of item.clips) clipTo(page, clip);
		page.concat(item.matrix);
		switch (item.kind) {
			case 'path': {
				const segments = parsePath(item.d);
				if (segments?.length) paintPdfPath(page, segments, item);
				break;
			}
			case 'image':
				paintPdfImage(page, item);
				break;
			case 'text':
				paintText(page, item, fonts, addDiagnostic);
				break;
			case 'link':
				page.recordTextLink({ url: item.url, rect: item.rect });
				break;
			case 'svg':
				if (item.omitUnsupportedLayers) {
					const report = drawSvgLayers(page, item.svg, item.images, fonts.set, item.alpha);
					omitted.push(...report.omitted);
					notes.push(...report.notes);
				} else {
					try {
						page.paint(() => {
							for (const code of drawSvgSubtree(page, item.svg, item.images, fonts.set, item.alpha))
								addDiagnostic({ code });
						});
					} catch {
						addDiagnostic({ code: 'drawingPartMissing' });
					}
				}
				break;
		}
		page.restore();
	}
	return { diagnostics: [...diagnostics.values()], omitted, notes };
}
