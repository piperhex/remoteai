/**
 * A PDF 1.4 writer for vector pages: each page is a content stream plus the fonts (standard 14,
 * not embedded), constant-alpha states and image XObjects it names. Pages may also hold only a
 * JPEG picture, so one document can mix vector and raster pages. DOM-free; callers own the Blob.
 * Raster-only documents can use `pdf-pages.ts`.
 */
import { composeAffine, type AffineMatrix } from '../../geometry/affine';
import { zlibCompress } from '../../opc/index';
import { pdfLiteral, usesBuiltInEncoding } from './pdf-fonts';
import { simpleFontUnicodeCMap } from './pdf-cid-font';
import type { PdfCidFont } from './pdf-cid-font';
import {
	fileIdentifier,
	infoDates,
	infoText,
	pdfALevel,
	PDF_PRODUCER,
	writeArchiveObjects,
} from './pdf-archive';
import { writeAssociatedFiles, type PdfAttachment } from './pdf-attachments';
import {
	pdfOperatorTransforms,
	transformPdfTextLinks,
	type PdfTextLink,
	type PdfTextLinkMark,
} from './pdf-text-links';
import {
	pdfName,
	pdfTextString,
	structAnnotations,
	writeAnnotation,
	writeOutline,
	writeStructTree,
	type PdfAnnotation,
	type PdfObjectSink,
	type PdfOutlineItem,
	type PdfStructElement,
} from './pdf-structure';

export { pdfTextString } from './pdf-structure';
export type * from './pdf-structure';

/** Pixel data for one image XObject. `data` is the (optionally compressed) sample stream. */
export interface PdfImageResource {
	width: number;
	height: number;
	/** 8-bit RGB samples, a Flate stream of them, or JPEG bytes (`DCTDecode`). */
	data: Uint8Array;
	filter?: 'FlateDecode' | 'DCTDecode';
	/** Smooth sampling when the image is scaled on the page. */
	interpolate?: boolean;
	/** A copy of the original filtered PNG datastream, with this many channels. */
	pngPredictor?: 1 | 3;
	/** Bits per component (8 unless 1/2/4/16 from PNG passthrough). */
	bitsPerComponent?: 1 | 2 | 4 | 8 | 16;
	/** RGB palette bytes (`3 * n`) for `/Indexed /DeviceRGB` images. */
	palette?: Uint8Array;
	/** The samples' colour space; RGB unless set (a greyscale JPEG keeps its one channel). */
	colorSpace?: 'DeviceRGB' | 'DeviceGray' | 'DeviceCMYK';
	/** Optional PDF `/Decode` array entries (e.g. inverted CMYK `[1 0 1 0 1 0 1 0]`). */
	decode?: readonly number[];
	/** Optional 8-bit alpha plane of the same pixel size. */
	alpha?: { data: Uint8Array; filter?: 'FlateDecode'; matte?: readonly number[] };
}

/** An axial (linear) or radial gradient painted with the `sh` operator in the current space. */
export interface PdfShading {
	kind: 'axial' | 'radial';
	/** Axial: x0 y0 x1 y1. Radial: x0 y0 r0 x1 y1 r1. */
	coords: readonly number[];
	/** Colour stops with offsets in 0..1, in order. */
	stops: readonly { offset: number; r: number; g: number; b: number; a?: number }[];
	/** Path bounds (x, y, width, height) and gradient transforms for a per-stop opacity mask. */
	opacityMask?: {
		bounds: readonly [number, number, number, number];
		matrices: readonly AffineMatrix[];
	};
}

const num = (value: number): string => {
	if (!Number.isFinite(value)) return '0';
	const scaled = Math.round(value * 1_000_000);
	if (scaled === 0) return '0';
	const sign = scaled < 0 ? '-' : '';
	const abs = scaled < 0 ? -scaled : scaled;
	const whole = Math.floor(abs / 1_000_000);
	let frac = abs - whole * 1_000_000;
	if (frac === 0) return `${sign}${whole}`;
	let digits = 6;
	while (frac % 10 === 0) {
		frac /= 10;
		digits--;
	}
	return `${sign}${whole}.${String(frac).padStart(digits, '0')}`;
};

/** Spacing and text state for one run of text. */
export interface PdfTextSpacing {
	/** Extra space after each space character, in text space units. */
	word?: number;
	/** Extra space after each character, in text space units. */
	character?: number;
	/** Horizontal scaling in percent (`Tz`), so a run can be fitted to a measured width. */
	scale?: number;
	/** Embedded text only: the glyph to write for a one-character text (a colour layer). */
	glyph?: number;
	/** Embedded text only: shaped glyphs and the Unicode text each one represents. */
	glyphs?: readonly { glyph: number; text: string }[];
	/** Invisible text (render mode 3): selectable and searchable over a picture of it. */
	invisible?: boolean;
	/** Horizontal shear of the text matrix (a synthetic oblique): the glyphs lean right by this slope. */
	skew?: number;
	/** Fill and stroke the glyphs (render mode 2) with the pen the caller set: a synthetic bold. */
	emboldened?: boolean;
	/** Stroke the glyphs only (render mode 1) with the pen the caller set: outlined text. */
	outlined?: boolean;
	/**
	 * Embedded text only: the size written in `Tf` when the glyphs are drawn at another size than
	 * the one they advance by. Each glyph keeps its advance at the run's size, through `TJ` offsets
	 * in whole thousandths of an em that never let the error add up (Word's PDFs draw text this way).
	 */
	drawSize?: number;
	/**
	 * Embedded text only: pair kerning, in 1/1000 em added to the advance after each character
	 * (negative pulls the next one closer). Written as `TJ` offsets in whole thousandths, each
	 * rounding the error still left, so no horizontal scaling is needed to fit a kerned run.
	 */
	kerning?: readonly number[];
	/**
	 * Embedded text only: explicit `TJ` offsets in 1/1000 em after each character, replacing
	 * `drawSize` size corrections, pair kerning and word spacing.
	 */
	adjustments?: readonly number[];
	/** Standard text only: Unicode for a glyph drawn with a replacement WinAnsi byte. */
	replacementText?: readonly { index: number; text: string }[];
}

function standardTextOperators(text: string, replacements: PdfTextSpacing['replacementText']) {
	if (!replacements?.length) return `${pdfLiteral(text)} Tj`;
	const operators: string[] = [];
	let start = 0;
	for (const replacement of replacements) {
		const { index } = replacement;
		if (index > start) operators.push(`${pdfLiteral(text.slice(start, index))} Tj`);
		operators.push(
			`/Span <</ActualText ${pdfTextString(replacement.text)}>> BDC ${pdfLiteral(text.charAt(index))} Tj EMC`,
		);
		start = index + 1;
	}
	if (start < text.length) operators.push(`${pdfLiteral(text.slice(start))} Tj`);
	return operators.join(' ');
}

/**
 * The `TJ` offset after each glyph of advance `widths` (in 1/1000 em) that keeps it on its advance
 * at `size` while it is drawn at `drawSize`: whole numbers, each rounding the error still left.
 */
export function sizeCorrections(
	widths: readonly number[],
	size: number,
	drawSize: number,
): number[] {
	const ratio = size / drawSize - 1;
	return wholeOffsets(widths.map((width) => width * ratio));
}

/**
 * `TJ` offsets (whole thousandths, positive moves the next glyph left) for `shifts` in 1/1000 em
 * after each glyph (positive moves the next one right), each rounding the error still left.
 */
function wholeOffsets(shifts: readonly number[]): number[] {
	let wanted = 0;
	let applied = 0;
	return shifts.map((shift) => {
		wanted += shift;
		const step = Math.round(wanted - applied);
		applied += step;
		return step === 0 ? 0 : -step;
	});
}

/** The `Tz` and `Tr` operators a run needs, with a leading space; empty for the defaults. */
const textState = (spacing: PdfTextSpacing): string =>
	`${scaled(spacing) ? ` ${num(spacing.scale!)} Tz` : ''}${spacing.invisible ? ' 3 Tr' : ''}${spacing.emboldened ? ' 2 Tr' : ''}${spacing.outlined ? ' 1 Tr' : ''}`;
const scaled = (spacing: PdfTextSpacing): boolean =>
	spacing.scale !== undefined && Math.abs(spacing.scale - 100) > 1e-6;
/** Text state outlives `ET`, so a run that changed it puts the defaults back. */
const textReset = (spacing: PdfTextSpacing): string =>
	`${scaled(spacing) ? ' 100 Tz' : ''}${spacing.invisible || spacing.emboldened || spacing.outlined ? ' 0 Tr' : ''}`;

function resourceName<T>(
	value: T,
	resources: Map<string, T>,
	names: Map<T, string>,
	prefix: string,
): string {
	const cached = names.get(value);
	if (cached && resources.get(cached) === value) return cached;
	for (const [name, resource] of resources) {
		if (resource !== value) continue;
		names.set(value, name);
		return name;
	}
	const name = `${prefix}${resources.size}`;
	resources.set(name, value);
	names.set(value, name);
	return name;
}

type PdfAlphaState = { fill: number; stroke: number; blend?: string };

interface PdfTilingPattern {
	tile: PdfVectorPage;
	matrix: AffineMatrix;
}

function pdfShadings(shadings: ReadonlyMap<string, PdfShading>): string {
	return [...shadings].map(([name, shading]) => `/${name} ${shadingDict(shading)}`).join(' ');
}

function pdfAlphaStates(states: ReadonlyMap<string, PdfAlphaState>): string {
	return [...states]
		.map(
			([name, state]) =>
				`/${name} << /ca ${num(state.fill)} /CA ${num(state.stroke)}${state.blend ? ` /BM /${state.blend}` : ''} >>`,
		)
		.join(' ');
}

/** One page under construction: append operators, then hand it to `buildVectorPdf`. */
export class PdfVectorPage {
	readonly #ops: string[] = [];
	readonly #fontNames = new Map<string, string>();
	readonly #embeddedFontNames = new Map<PdfCidFont, string>();
	readonly #alphaNames = new Map<string, string>();
	#fillColor: string | undefined;
	#canExtendText = false;
	#textLinks: PdfTextLinkMark[] | undefined;
	#readTransform: ReturnType<typeof pdfOperatorTransforms> | undefined;
	readonly fonts = new Map<string, string>();
	readonly alphas = new Map<string, PdfAlphaState>();
	readonly images = new Map<string, PdfImageResource>();
	readonly embeddedFonts = new Map<string, PdfCidFont>();
	readonly shadings = new Map<string, PdfShading>();
	readonly patterns = new Map<string, PdfTilingPattern>();
	/** Links and notes placed on the page. */
	readonly annotations: PdfAnnotation[] = [];
	#mcid = 0;
	#rgbPrecision: number | undefined;
	constructor(
		/** Page size in points. */
		readonly width: number,
		readonly height: number,
		/** Selects the PDF DeviceGray space for neutral solid fills and strokes. */
		private readonly paintOptions?: { deviceGrayForNeutral?: boolean },
	) {
		if (!(width > 0 && height > 0) || !Number.isFinite(width + height))
			throw new Error('PDF page sizes must be positive and finite.');
	}
	get content(): string {
		return this.#ops.join('\n');
	}
	get operatorCount(): number {
		return this.#ops.length;
	}
	/** Keep a new line in a separate text object and restate its fill for PDF text extraction. */
	beginTextLine(): void {
		this.#canExtendText = false;
		this.#fillColor = undefined;
	}
	/** Start a new PDF text object for the next visual line. */
	breakTextObject(): void {
		this.#canExtendText = false;
	}
	op(operator: string): void {
		this.#fillColor = undefined;
		this.#canExtendText = false;
		this.#ops.push(operator);
	}
	/** Emits an operator known to leave the nonstroking colour intact. */
	#opKeepingFill(operator: string): void {
		const fill = this.#fillColor;
		this.op(operator);
		if (this.op === PdfVectorPage.prototype.op) this.#fillColor = fill;
	}

	/** Shares a text object while each run keeps its own matrix, font, and spacing. */
	#writeText(operator: string): void {
		const previous = this.#canExtendText ? this.#ops.at(-1) : undefined;
		if (previous && previous.length + operator.length <= 4096) {
			this.#ops[this.#ops.length - 1] = `${previous.slice(0, -3)}\n${operator.slice(3)}`;
		} else this.#opKeepingFill(operator);
		// A run with text-state resets after ET is a boundary, as is a custom operator writer.
		this.#canExtendText = operator.endsWith(' ET') && this.op === PdfVectorPage.prototype.op;
	}
	/** Collect text links in the user space active when drawing starts. */
	captureTextLinks<T>(draw: () => T): { result: T; links: PdfTextLink[] } {
		const start = this.#ops.length;
		const marks: PdfTextLinkMark[] = [];
		const previous = this.#textLinks;
		this.#textLinks = marks;
		this.#canExtendText = false;
		try {
			const result = draw();
			return { result, links: transformPdfTextLinks(this.#ops, start, marks) };
		} finally {
			this.#textLinks = previous;
		}
	}
	recordTextLink(link: PdfTextLink): void {
		this.#textLinks?.push({ ...link, afterOperator: this.#ops.length });
		this.#canExtendText = false;
	}
	/** Applies a drawing atomically, restoring the page if the painter throws. */
	paint(draw: () => void): void {
		const operators = this.#ops.length;
		const marked = this.#mcid;
		const annotations = this.annotations.length;
		const textLinks = this.#textLinks?.length ?? 0;
		const resources = [
			this.fonts,
			this.alphas,
			this.images,
			this.embeddedFonts,
			this.shadings,
			this.patterns,
		] as const;
		const sizes = resources.map((resource) => resource.size);
		this.#canExtendText = false;
		try {
			draw();
		} catch (error) {
			this.#ops.length = operators;
			this.#readTransform = undefined;
			this.#fillColor = undefined;
			this.#canExtendText = false;
			this.#fontNames.clear();
			this.#embeddedFontNames.clear();
			this.#alphaNames.clear();
			this.#mcid = marked;
			this.annotations.length = annotations;
			if (this.#textLinks) this.#textLinks.length = textLinks;
			resources.forEach((resource, index) => {
				if (resource.size === sizes[index]) return;
				let position = 0;
				for (const name of resource.keys()) if (position++ >= sizes[index]!) resource.delete(name);
			});
			throw error;
		}
	}
	/**
	 * Draws as if before the operator at `index` (an earlier `operatorCount`), for content known
	 * only later. The drawing starts from unknown fill and text state, and must leave the graphics
	 * state as it found it.
	 */
	drawAt(index: number, draw: () => void): void {
		const end = this.#ops.length;
		this.beginTextLine();
		draw();
		this.#ops.splice(index, 0, ...this.#ops.splice(end));
		this.beginTextLine();
		this.#readTransform = undefined;
	}
	/** Marked-content ids handed out so far (the next one's value). */
	get markedContentCount(): number {
		return this.#mcid;
	}
	/** Opens a tagged marked-content sequence (`/P <</MCID n>> BDC`); returns its id. */
	beginMarked(tag: string): number {
		const mcid = this.#mcid++;
		this.op(`${pdfName(tag)} <</MCID ${mcid}>> BDC`);
		return mcid;
	}
	/** Opens an artifact sequence: content that is not part of the document's text (`BDC`). */
	beginArtifact(type?: 'Pagination' | 'Layout', subtype?: 'Header' | 'Footer' | 'Watermark'): void {
		const entries = [type ? `/Type /${type}` : '', subtype ? `/Subtype /${subtype}` : '']
			.filter(Boolean)
			.join(' ');
		this.op(entries ? `/Artifact <<${entries}>> BDC` : '/Artifact BMC');
	}
	endMarked(): void {
		this.op('EMC');
	}
	annotate(annotation: PdfAnnotation): void {
		this.annotations.push(annotation);
	}
	save = () => this.op('q');
	restore = () => this.op('Q');
	concat(m: readonly number[]): void {
		this.op(`${m.map(num).join(' ')} cm`);
	}
	/** Uses the specified number of significant digits for DeviceRGB while painting. */
	withRgbPrecision(precision: number, draw: () => void): void {
		const previous = this.#rgbPrecision;
		this.#rgbPrecision = precision;
		try {
			draw();
		} finally {
			this.#rgbPrecision = previous;
		}
	}
	#rgb(r: number, g: number, b: number): string {
		const precision = this.#rgbPrecision;
		return [r, g, b]
			.map((channel) =>
				num(precision === undefined ? channel : Number(channel.toPrecision(precision))),
			)
			.join(' ');
	}
	fillColor(r: number, g: number, b: number): void {
		const color =
			this.paintOptions?.deviceGrayForNeutral && r === g && g === b
				? `${num(r)} g`
				: `${this.#rgb(r, g, b)} rg`;
		if (color === this.#fillColor) return;
		this.op(color);
		if (this.op === PdfVectorPage.prototype.op) this.#fillColor = color;
	}
	strokeColor(r: number, g: number, b: number): void {
		this.op(
			this.paintOptions?.deviceGrayForNeutral && r === g && g === b
				? `${num(r)} G`
				: `${this.#rgb(r, g, b)} RG`,
		);
	}
	lineStyle(width: number, cap: number, join: number, dash: readonly number[] = []): void {
		this.op(`${num(width)} w ${cap} J ${join} j [${dash.map(num).join(' ')}] 0 d`);
	}
	/** Constant fill and stroke opacity, with an optional blend mode name (`Lighten`). */
	alpha(fill: number, stroke = fill, blend?: string): void {
		const key = `${fill}/${stroke}/${blend === undefined ? '-' : `+${blend}`}`;
		let name = this.#alphaNames.get(key);
		const cached = name ? this.alphas.get(name) : undefined;
		if (!cached || cached.fill !== fill || cached.stroke !== stroke || cached.blend !== blend) {
			name = undefined;
			for (const [candidate, state] of this.alphas) {
				if (state.fill !== fill || state.stroke !== stroke || state.blend !== blend) continue;
				name = candidate;
				break;
			}
		}
		if (!name) {
			name = `GS${this.alphas.size}`;
			this.alphas.set(name, blend ? { fill, stroke, blend } : { fill, stroke });
		}
		this.#alphaNames.set(key, name);
		this.#opKeepingFill(`/${name} gs`);
	}
	rect(x: number, y: number, w: number, h: number): void {
		this.op(`${[x, y, w, h].map(num).join(' ')} re`);
	}
	font(baseFont: string): string {
		return resourceName(baseFont, this.fonts, this.#fontNames, 'F');
	}
	/**
	 * One run of text with a y-down text matrix, so glyphs read upright in a y-down space.
	 * `text` must already be a WinAnsi string.
	 */
	text(
		baseFont: string,
		size: number,
		x: number,
		y: number,
		text: string,
		spacing: PdfTextSpacing = {},
	): void {
		this.#writeText(
			`BT /${this.font(baseFont)} ${num(size)} Tf 1 0 ${num(spacing.skew ?? 0)} -1 ${num(x)} ${num(y)} Tm ${num(
				spacing.character ?? 0,
			)} Tc ${num(spacing.word ?? 0)} Tw${textState(spacing)} ${standardTextOperators(text, spacing.replacementText)} ET${textReset(spacing)}`,
		);
	}
	/**
	 * Text in an embedded font (2-byte CIDs), y-down like `text`. Word spacing is emulated with
	 * kerning after each space, since `Tw` does not apply to multi-byte codes.
	 */
	embeddedText(
		font: PdfCidFont,
		size: number,
		x: number,
		y: number,
		text: string,
		spacing: PdfTextSpacing = {},
	): void {
		const name = resourceName(font, this.embeddedFonts, this.#embeddedFontNames, 'E');
		const drawSize = spacing.drawSize ?? size;
		const word = spacing.word ? -(spacing.word * 1000) / drawSize : 0;
		const glyphs = spacing.glyphs;
		const chars = glyphs?.map((cluster) => cluster.text) ?? [...text];
		const adjustments = spacing.adjustments;
		const corrections =
			adjustments || drawSize === size
				? undefined
				: sizeCorrections(
						chars.map((char, index) =>
							glyphs && font.pdfGlyphWidth
								? font.pdfGlyphWidth(glyphs[index]!.glyph)
								: (font.pdfWidth?.(char) ?? Math.round(font.width(char) * 1000)),
						),
						size,
						drawSize,
					);
		const kerning = adjustments || !spacing.kerning ? undefined : wholeOffsets(spacing.kerning);
		const parts: string[] = [];
		let run = '';
		chars.forEach((char, index) => {
			const cluster = glyphs?.[index];
			const glyph = cluster?.glyph ?? spacing.glyph;
			run +=
				glyph === undefined
					? font.encode(char)
					: font.encodeGlyph!(glyph, char, cluster !== undefined);
			const offset = adjustments
				? (adjustments[index] ?? 0)
				: (corrections?.[index] ?? 0) + (kerning?.[index] ?? 0) + (char === ' ' ? word : 0);
			if (!offset) return;
			parts.push(`<${run}>`, num(offset));
			run = '';
		});
		if (run) parts.push(`<${run}>`);
		this.#writeText(
			`BT /${name} ${num(drawSize)} Tf 1 0 ${num(spacing.skew ?? 0)} -1 ${num(x)} ${num(y)} Tm ${num(
				spacing.character ?? 0,
			)} Tc${textState(spacing)} [${parts.join(' ')}] TJ ET${textReset(spacing)}`,
		);
	}
	/** Paint a gradient over the current clip, in the current space. */
	paintShading(shading: PdfShading, matrices: readonly AffineMatrix[] = []): void {
		const name = `Sh${this.shadings.size}`;
		this.shadings.set(name, shading);
		if (shading.opacityMask) this.op(`/${name}Mask gs`);
		for (const matrix of matrices) this.concat(matrix);
		this.op(`/${name} sh`);
	}
	/** Current map from user space to PDF coordinates, including emitted rounding. */
	currentTransform(): AffineMatrix {
		const transform = (this.#readTransform ??= pdfOperatorTransforms(this.#ops));
		return transform(this.#ops.length);
	}
	/** Set a repeating vector tile as the fill paint in the current user space. */
	fillPattern(tile: PdfVectorPage, matrices: readonly AffineMatrix[] = []): void {
		const name = `P${this.patterns.size}`;
		const matrix = matrices.reduce(composeAffine, this.currentTransform());
		this.patterns.set(name, { tile, matrix });
		this.op(`/Pattern cs /${name} scn`);
	}
	image(resource: PdfImageResource): string {
		let name = [...this.images].find(([, existing]) => existing === resource)?.[0];
		if (!name) {
			name = `Im${this.images.size}`;
			this.images.set(name, resource);
		}
		return name;
	}
	/** Paint an image into the unit square of the current space (y up). */
	drawImage(resource: PdfImageResource): void {
		this.op(`/${this.image(resource)} Do`);
	}
}

export interface PdfVectorOptions {
	title?: string;
	author?: string;
	subject?: string;
	keywords?: string;
	/** Natural language of the document (`/Lang` in the catalog), e.g. `en-US`. */
	language?: string;
	/** Composite each page in the DeviceRGB color space. Ignored for PDF/A-1. */
	deviceRgbPageGroup?: boolean;
	/**
	 * The logical structure (usually one `Document` element): the file becomes a tagged PDF whose
	 * elements refer to the pages' marked content (`PdfVectorPage.beginMarked`).
	 */
	structure?: PdfStructElement;
	/** Bookmarks shown in the viewer's navigation pane. */
	outline?: readonly PdfOutlineItem[];
	/** Blend transparent content and antialiased edges in DeviceRGB on each page. */
	pageRgbTransparencyGroup?: boolean;
	/**
	 * Writes the PDF/A-2 parts: XMP metadata, an sRGB output intent and the file identifier. The
	 * file conforms only if its text uses embedded fonts (no standard-14 font); it then declares
	 * level U (`pdfALevel`), else B.
	 */
	pdfA?: boolean;
	/** Explicit PDF/A-2 conformance level (`A`, `U` or `B`) to declare in XMP. */
	pdfALevel?: import('./pdf-archive').PdfALevel;
	pdfAPart?: 1 | 2 | 3;
	attachments?: readonly PdfAttachment[];
	xmpExtensions?: string;
	/** Writes PDF/UA-1 identification (`pdfuaid:part` = 1) in XMP metadata. */
	pdfUa?: boolean;
	/** Creation date written with `pdfA` or `pdfUa`; now by default. */
	date?: Date;
}

const latin1 = (text: string): Uint8Array => {
	const bytes = new Uint8Array(text.length);
	for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index) & 0xff;
	return bytes;
};

function shadingDict(shading: PdfShading, opacity = false): string {
	const stops = shading.stops.length ? shading.stops : [{ offset: 0, r: 0, g: 0, b: 0 }];
	const colour = (s: PdfShading['stops'][number]) =>
		opacity ? `[${num(s.a ?? 1)}]` : `[${num(s.r)} ${num(s.g)} ${num(s.b)}]`;
	const pairs = stops.slice(1).map((stop, i) => {
		const from = stops[i]!;
		return `<< /FunctionType 2 /Domain [0 1] /C0 ${colour(from)} /C1 ${colour(stop)} /N 1 >>`;
	});
	const fn =
		pairs.length === 0
			? `<< /FunctionType 2 /Domain [0 1] /C0 ${colour(stops[0]!)} /C1 ${colour(stops[0]!)} /N 1 >>`
			: pairs.length === 1
				? pairs[0]!
				: `<< /FunctionType 3 /Domain [0 1] /Functions [${pairs.join(' ')}] /Bounds [${stops
						.slice(1, -1)
						.map((s) => num(Math.min(1, Math.max(0, s.offset))))
						.join(' ')}] /Encode [${pairs.map(() => '0 1').join(' ')}] >>`;
	return `<< /ShadingType ${shading.kind === 'axial' ? 2 : 3} /ColorSpace /${opacity ? 'DeviceGray' : 'DeviceRGB'} /Coords [${shading.coords.map(num).join(' ')}] /Function ${fn} /Extend [true true] >>`;
}

/** A luminosity mask in path space mirrors the colour shading, including all its transforms. */
function graphicsStates(page: PdfVectorPage, sink: PdfObjectSink): string {
	const states = [pdfAlphaStates(page.alphas)];
	for (const [name, shading] of page.shadings) {
		if (!shading.opacityMask) continue;
		const {
			bounds: [x, y, w, h],
			matrices,
		} = shading.opacityMask;
		const id = sink.allocate();
		const box = [x, y, x + w, y + h].map(num).join(' ');
		const ops = matrices.map((matrix) => `${matrix.map(num).join(' ')} cm`);
		sink.stream(
			id,
			`/Type /XObject /Subtype /Form /BBox [${box}] /Group << /S /Transparency /CS /DeviceGray /I true >> /Resources << /Shading << /Alpha ${shadingDict(shading, true)} >> >>`,
			latin1([...ops, '/Alpha sh'].join('\n')),
		);
		states.push(`/${name}Mask << /SMask << /S /Luminosity /G ${id} 0 R >> >>`);
	}
	return states.join(' ');
}

type ObjectWriter = (id: number, body: string) => void;
type StreamWriter = (id: number, dictionary: string, data: Uint8Array, filtered?: boolean) => void;

/** Objects of an embedded subset font starting at `id`; returns the next free id. */
function writeEmbeddedFont(
	font: PdfCidFont,
	id: number,
	object: ObjectWriter,
	stream: StreamWriter,
	includeCidSet: boolean,
): number {
	const parts = font.build();
	const base = `${[...'ABCDEF'].map((_, i) => String.fromCharCode(65 + ((id * 7 + i * 5) % 26))).join('')}+${font.family.replace(/[^A-Za-z0-9]/g, '') || 'Font'}`;
	const [type0, cid, descriptor, file, unicode] = [id, id + 1, id + 2, id + 3, id + 4];
	const d = parts.descriptor;
	const cidSet = includeCidSet ? ` /CIDSet ${id + 5} 0 R` : '';
	object(
		type0,
		`<< /Type /Font /Subtype /Type0 /BaseFont /${base} /Encoding /Identity-H /DescendantFonts [${cid} 0 R] /ToUnicode ${unicode} 0 R >>`,
	);
	object(
		cid,
		`<< /Type /Font /Subtype /CIDFontType2 /BaseFont /${base} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ${descriptor} 0 R /CIDToGIDMap /Identity /DW 1000 /W [0 [${parts.widths.join(' ')}]] >>`,
	);
	object(
		descriptor,
		`<< /Type /FontDescriptor /FontName /${base} /Flags ${d.flags} /FontBBox [${d.bbox.join(' ')}] /ItalicAngle ${num(d.italicAngle)} /Ascent ${d.ascent} /Descent ${d.descent} /CapHeight ${d.capHeight} /StemV ${d.stemV} /FontFile2 ${file} 0 R${cidSet} >>`,
	);
	stream(file, `/Length1 ${parts.fontFile.length}`, parts.fontFile);
	stream(unicode, '', latin1(parts.toUnicode));
	if (includeCidSet) {
		const set = new Uint8Array(Math.ceil(parts.widths.length / 8));
		for (let cid = 0; cid < parts.widths.length; cid++)
			set[cid >> 3] = (set[cid >> 3] ?? 0) | (0x80 >> (cid & 7));
		stream(id + 5, '', set);
	}
	return id + (includeCidSet ? 6 : 5);
}

/** Assemble the PDF as chunks without a final full-document copy, for streaming output. */
export function buildVectorPdfChunks(
	pages: readonly PdfVectorPage[],
	options: PdfVectorOptions = {},
): { chunks: Uint8Array[]; byteLength: number } {
	if (!pages.length) throw new Error('A PDF needs at least one page.');
	const chunks: Uint8Array[] = [];
	const offsets: number[] = [];
	let position = 0;
	const emit = (chunk: string | Uint8Array) => {
		const bytes = typeof chunk === 'string' ? latin1(chunk) : chunk;
		chunks.push(bytes);
		position += bytes.length;
	};
	const object = (id: number, body: string) => {
		offsets[id] = position;
		emit(`${id} 0 obj\n${body}\nendobj\n`);
	};
	// Every stream is Flate-compressed here unless its caller already filtered the bytes (`filtered`).
	// `/Length1` (a font's uncompressed size) stays the length of the original bytes.
	const stream = (id: number, dictionary: string, data: Uint8Array, filtered = false) => {
		const packed = filtered ? data : zlibCompress(data);
		const entries = [dictionary, filtered ? '' : '/Filter /FlateDecode'].filter(Boolean);
		offsets[id] = position;
		emit(`${id} 0 obj\n<< ${entries.join(' ')} /Length ${packed.length} >>\nstream\n`);
		emit(packed);
		emit('\nendstream\nendobj\n');
	};
	emit(`%PDF-${options.pdfA && options.pdfAPart !== 1 ? '1.7' : '1.4'}\n%\xe2\xe3\xcf\xd3\n`);
	// 1 catalog, 2 page tree, 3 info; the rest from 4.
	let next = 4;
	const fontIds = new Map<string, number>();
	const embeddedIds = new Map<PdfCidFont, number>();
	const kids: number[] = [];
	// Links and bookmarks name pages that may come later, so their numbers are taken first.
	const pageIds = new Map<PdfVectorPage, number>();
	const structure = options.structure;
	if (structure || options.outline?.length || pages.some((page) => page.annotations.length))
		for (const page of pages) if (!pageIds.has(page)) pageIds.set(page, next++);
	const sink: PdfObjectSink = {
		object,
		stream: (id, dictionary, data, raw) => stream(id, dictionary, data, raw),
		allocate: () => next++,
		pageId: (page) => pageIds.get(page),
	};
	const tagged = structure ? structAnnotations(structure) : new Set<PdfAnnotation>();
	const pageKeys = new Map<PdfVectorPage, number>();
	const annotationIds = new Map<PdfAnnotation, { id: number; key: number }>();
	let nextKey = pages.length;
	// Tiling patterns have their own resource dictionary. Reuse the page's image writer
	// (including its soft masks) and share repeated tiles within the document.
	const imageIds = new Map<PdfImageResource, number>();
	const imageResources = (page: PdfVectorPage) => {
		const xobjects: string[] = [];
		for (const [name, image] of page.images) {
			const existing = imageIds.get(image);
			if (existing !== undefined) {
				xobjects.push(`/${name} ${existing} 0 R`);
				continue;
			}
			if (!(image.width > 0 && image.height > 0))
				throw new Error('PDF images need a positive pixel size.');
			let mask = '';
			if (image.alpha) {
				const maskId = next++;
				const matte = image.alpha.matte ? ` /Matte [${image.alpha.matte.map(num).join(' ')}]` : '';
				stream(
					maskId,
					`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceGray /BitsPerComponent 8${matte}${image.alpha.filter ? ` /Filter /${image.alpha.filter}` : ''}`,
					image.alpha.data,
					!!image.alpha.filter,
				);
				mask = ` /SMask ${maskId} 0 R`;
			}
			const id = next++;
			const bpc = image.bitsPerComponent ?? 8;
			let colorSpace: string;
			if (image.palette) {
				const hival = Math.floor(image.palette.length / 3) - 1;
				let hex = '';
				for (let i = 0; i < image.palette.length; i++)
					hex += image.palette[i]!.toString(16).padStart(2, '0');
				colorSpace = `[/Indexed /DeviceRGB ${hival} <${hex}>]`;
			} else {
				colorSpace = `/${image.colorSpace ?? 'DeviceRGB'}`;
			}
			const decodeParms =
				image.filter === 'FlateDecode' && image.pngPredictor
					? ` /DecodeParms << /Predictor 15 /Colors ${image.pngPredictor} /BitsPerComponent ${bpc} /Columns ${image.width} >>`
					: '';
			const decodeArray = image.decode ? ` /Decode [${image.decode.join(' ')}]` : '';
			const interpolate = image.interpolate ? ' /Interpolate true' : '';
			stream(
				id,
				`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace ${colorSpace} /BitsPerComponent ${bpc}${image.filter ? ` /Filter /${image.filter}` : ''}${decodeParms}${decodeArray}${interpolate}${mask}`,
				image.data,
				!!image.filter,
			);
			imageIds.set(image, id);
			xobjects.push(`/${name} ${id} 0 R`);
		}
		return xobjects.join(' ');
	};
	pages.forEach((page, index) => {
		const xobjects = imageResources(page);
		const fontEntries: string[] = [];
		for (const [name, base] of page.fonts) {
			let id = fontIds.get(base);
			if (!id) {
				id = next++;
				fontIds.set(base, id);
				let toUnicode = '';
				if (base === 'ZapfDingbats') {
					const cmap = next++;
					stream(
						cmap,
						'',
						new TextEncoder().encode(
							simpleFontUnicodeCMap([
								[0x20, 0x20],
								[0x6c, 0x25cf],
							]),
						),
					);
					toUnicode = ` /ToUnicode ${cmap} 0 R`;
				}
				object(
					id,
					`<< /Type /Font /Subtype /Type1 /BaseFont /${base}${usesBuiltInEncoding(base) ? '' : ' /Encoding /WinAnsiEncoding'}${toUnicode} >>`,
				);
			}
			fontEntries.push(`/${name} ${id} 0 R`);
		}
		for (const [name, font] of page.embeddedFonts) {
			let id = embeddedIds.get(font);
			if (!id) {
				id = next;
				embeddedIds.set(font, id);
				next = writeEmbeddedFont(font, id, object, stream, options.pdfAPart === 1);
			}
			fontEntries.push(`/${name} ${id} 0 R`);
		}
		const shadings = pdfShadings(page.shadings);
		const states = graphicsStates(page, sink);
		const patterns = [...page.patterns].map(([name, { matrix, tile }]) => {
			const id = next++;
			const w = num(tile.width);
			const h = num(tile.height);
			stream(
				id,
				`/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 ${w} ${h}] /XStep ${w} /YStep ${h} /Matrix [${matrix.map(num).join(' ')}] /Resources << /ExtGState << ${graphicsStates(tile, sink)} >> /Shading << ${pdfShadings(tile.shadings)} >> /XObject << ${imageResources(tile)} >> >>`,
				latin1(tile.content),
			);
			return `/${name} ${id} 0 R`;
		});
		const patternResources = patterns.length ? ` /Pattern << ${patterns.join(' ')} >>` : '';
		const content = latin1(page.content);
		const contentId = next++;
		stream(contentId, '', content);
		const annots: string[] = [];
		for (const annotation of page.annotations) {
			const key = tagged.has(annotation) ? nextKey : undefined;
			const id = writeAnnotation(annotation, sink, key);
			if (id === undefined) continue;
			annots.push(`${id} 0 R`);
			if (key !== undefined) annotationIds.set(annotation, { id, key: nextKey++ });
		}
		let extra = annots.length ? ` /Annots [${annots.join(' ')}]` : '';
		if ((options.pageRgbTransparencyGroup || options.deviceRgbPageGroup) && options.pdfAPart !== 1)
			extra += ' /Group << /Type /Group /S /Transparency /CS /DeviceRGB >>';
		if (structure) {
			extra += ' /Tabs /S';
			if (page.markedContentCount) {
				pageKeys.set(page, index);
				extra += ` /StructParents ${index}`;
			}
		}
		const pageId = pageIds.get(page) ?? next++;
		pageIds.set(page, pageId);
		kids.push(pageId);
		object(
			pageId,
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(page.width)} ${num(page.height)}] /Contents ${contentId} 0 R /Resources << /ProcSet [/PDF /Text /ImageC] /Font << ${fontEntries.join(' ')} >> /XObject << ${xobjects} >> /ExtGState << ${states} >> /Shading << ${shadings} >>${patternResources} >>${extra} >>`,
		);
	});
	let catalog = '';
	if (options.outline?.length)
		catalog += ` /Outlines ${writeOutline(options.outline, sink)} 0 R /PageMode /UseOutlines`;
	if (structure)
		catalog += ` /MarkInfo << /Marked true >> /StructTreeRoot ${writeStructTree(structure, sink, pageKeys, annotationIds, nextKey)} 0 R`;
	if (options.title) catalog += ' /ViewerPreferences << /DisplayDocTitle true >>';
	const date = options.date ?? new Date();
	if (options.pdfA || options.pdfUa) {
		const archiveLevel = options.pdfA ? (options.pdfALevel ?? pdfALevel(pages)) : undefined;
		catalog += writeArchiveObjects(sink, options, date, options.language, {
			...(archiveLevel ? { pdfA: archiveLevel } : {}),
			...(options.pdfAPart ? { pdfAPart: options.pdfAPart } : {}),
			...(options.pdfUa ? { pdfUa: true } : {}),
			...(options.xmpExtensions ? { xmpExtensions: options.xmpExtensions } : {}),
		});
	}
	if (options.pdfA && options.pdfAPart === 3 && options.attachments)
		catalog += writeAssociatedFiles(sink, options.attachments, date);
	const language =
		options.language && /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$/.test(options.language)
			? ` /Lang ${pdfLiteral(options.language)}`
			: '';
	object(1, `<< /Type /Catalog /Pages 2 0 R${language}${catalog} >>`);
	object(
		2,
		`<< /Type /Pages /Kids [${kids.map((id) => `${id} 0 R`).join(' ')}] /Count ${kids.length} >>`,
	);
	const info = (['title', 'author', 'subject', 'keywords'] as const)
		.filter((key) => options[key])
		.map(
			(key) =>
				` /${key[0]!.toUpperCase()}${key.slice(1)} ${pdfTextString(infoText(options[key]!))}`,
		)
		.join('');
	object(
		3,
		`<< /Producer (${PDF_PRODUCER})${info}${options.pdfA || options.pdfUa ? infoDates(date) : ''} >>`,
	);
	const id =
		options.pdfA || options.pdfUa
			? ` /ID ${fileIdentifier(`${date.toISOString()}\u0000${position}\u0000${info}\u0000${pages.length}`)}`
			: '';
	const xref = position;
	let table = `xref\n0 ${next}\n0000000000 65535 f \n`;
	for (let id = 1; id < next; id++)
		table += `${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`;
	emit(
		`${table}trailer\n<< /Size ${next} /Root 1 0 R /Info 3 0 R${id} >>\nstartxref\n${xref}\n%%EOF\n`,
	);
	return { chunks, byteLength: position };
}

/** Assemble the PDF bytes for one or more pages. */
export function buildVectorPdf(
	pages: readonly PdfVectorPage[],
	options: PdfVectorOptions = {},
): Uint8Array<ArrayBuffer> {
	const { chunks, byteLength } = buildVectorPdfChunks(pages, options);
	const result = new Uint8Array(new ArrayBuffer(byteLength));
	let offset = 0;
	for (const chunk of chunks) {
		result.set(chunk, offset);
		offset += chunk.length;
	}
	return result;
}
