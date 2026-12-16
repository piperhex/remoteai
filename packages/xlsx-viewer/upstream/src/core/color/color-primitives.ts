/**
 * Low-level colour primitives: hex/rgb conversion, clamping,
 * HSL conversion, and OOXML percent/fraction/angle parsers.
 *
 * These are the foundational colour operations used throughout the PPTX
 * editor. Higher-level colour parsing (from OOXML colour-choice nodes)
 * lives in `./color-utils.ts`; transforms in `./color-transforms.ts`.
 *
 * @module color-primitives
 */

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/**
 * Clamp a numeric value to the [0, 1] interval.
 *
 * Used extensively when converting OOXML percentage values to normalised
 * fractions for opacity, saturation, luminance, etc.
 *
 * @param value - The number to clamp.
 * @returns The value clamped to [0, 1].
 */
export function clampUnitInterval(value: number): number {
	return Math.min(1, Math.max(0, value));
}

/**
 * Normalise a hex colour string, ensuring it starts with `#` and
 * contains exactly 6 hex digits. Returns the fallback colour when
 * the input is missing, `"transparent"`, or malformed.
 *
 * @param value - Raw colour string (with or without leading `#`).
 * @param fallback - Colour to return when `value` is invalid. Defaults to `"#111827"` (dark grey).
 * @returns A valid `#RRGGBB` hex colour string.
 */
export function normalizeHexColor(value: string | undefined, fallback: string = '#111827'): string {
	if (!value || value === 'transparent') {
		return fallback;
	}
	const candidate = value.startsWith('#') ? value : `#${value}`;
	// Validate exactly 6 hex digits after the '#' prefix
	return /^#[0-9A-Fa-f]{6}$/.test(candidate) ? candidate : fallback;
}

function hexNibble(code: number): number {
	if (code >= 48 && code <= 57) return code - 48;
	if (code >= 65 && code <= 70) return code - 55;
	if (code >= 97 && code <= 102) return code - 87;
	return -1;
}

/**
 * Parse a `#RRGGBB` (or `RRGGBB`) hex colour into its individual
 * red, green, and blue channels (0-255 each).
 *
 * @param color - Hex colour string.
 * @returns An object with `r`, `g`, `b` channels, or `null` if the string is invalid.
 */
export function hexToRgbChannels(color: string): { r: number; g: number; b: number } | null {
	const start = color.charCodeAt(0) === 35 ? 1 : 0;
	if (color.length - start !== 6) return null;
	const r1 = hexNibble(color.charCodeAt(start));
	const r2 = hexNibble(color.charCodeAt(start + 1));
	const g1 = hexNibble(color.charCodeAt(start + 2));
	const g2 = hexNibble(color.charCodeAt(start + 3));
	const b1 = hexNibble(color.charCodeAt(start + 4));
	const b2 = hexNibble(color.charCodeAt(start + 5));
	if ((r1 | r2 | g1 | g2 | b1 | b2) < 0) return null;
	return {
		r: (r1 << 4) | r2,
		g: (g1 << 4) | g2,
		b: (b1 << 4) | b2,
	};
}

/**
 * Convert a hex colour to an `rgba()` CSS colour string with the
 * given opacity. If `opacity` is `undefined`, the original hex
 * string is returned unchanged.
 *
 * @param color - A `#RRGGBB` hex colour string.
 * @param opacity - Opacity value in [0, 1], or `undefined` for full opacity.
 * @returns A CSS colour string (either the original hex or an `rgba(...)` string).
 */
export function colorWithOpacity(color: string, opacity: number | undefined): string {
	if (opacity === undefined) {
		return color;
	}
	const rgb = hexToRgbChannels(color);
	if (!rgb) {
		return color;
	}
	return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${clampUnitInterval(opacity)})`;
}

/**
 * Composite a colour with the given opacity onto an opaque white backdrop,
 * returning a flat `#RRGGBB` hex colour rather than an `rgba()` string.
 *
 * PowerPoint has no "page behind the page": a semi-transparent slide/layout/
 * master background is always shown against white, so `a:alpha` on a
 * background `a:solidFill` is not really transparency in the rendered deck,
 * it is a recipe for a flatter colour. `slide.backgroundColor` (and the
 * layout/master equivalents) is a single flat value painted behind every
 * binding's stage, which can itself sit on a white canvas, a dark
 * presentation-mode backdrop, or a thumbnail strip; emitting `rgba()` there
 * would let alpha show through those different backdrops, which PowerPoint
 * never does. Blending onto white once, here, keeps the value a plain hex
 * colour that renders identically everywhere. See issue #288.
 *
 * @param color - A `#RRGGBB` hex colour string.
 * @param opacity - Opacity in [0, 1]. `undefined` or `>= 1` returns `color` unchanged (nothing to blend).
 * @returns The blended `#RRGGBB` hex colour, or `color` unchanged when there is nothing to blend.
 */
export function blendColorOntoWhite(color: string, opacity: number | undefined): string {
	if (opacity === undefined) {
		return color;
	}
	const clamped = clampUnitInterval(opacity);
	if (clamped >= 1) {
		return color;
	}
	const rgb = hexToRgbChannels(color);
	if (!rgb) {
		return color;
	}
	const blendChannel = (channel: number): string => toHex(channel * clamped + 255 * (1 - clamped));
	return `#${blendChannel(rgb.r)}${blendChannel(rgb.g)}${blendChannel(rgb.b)}`;
}

// ---------------------------------------------------------------------------
// Drawing‑percent helper (OpenXML uses 100 000 = 100 %)
// ---------------------------------------------------------------------------

/**
 * Divisor that turns a percentage magnitude into a 0-1 fraction, chosen from
 * the notation the attribute is written in.
 *
 * `ST_Percentage` has two lexical forms and PowerPoint reads both. Transitional
 * parts spell 90% as `90000` (thousandths of a percent); strict parts spell the
 * same value `90%`. Scaling a strict literal by the transitional divisor is off
 * by a factor of 1000, which is the difference between 90% line spacing and the
 * lower clamp of the range.
 *
 * @param text - Trimmed raw attribute text.
 * @returns `100` for the literal form, `100000` for the thousandths form.
 */
function percentDivisorFor(text: string): 100 | 100000 {
	return text.endsWith('%') ? 100 : 100000;
}

/**
 * Parse an OOXML percentage value in either lexical form and return it as an
 * unclamped fraction, without assuming a scale from the caller's context.
 *
 * @param value - Raw attribute value from XML (string or number).
 * @returns Fraction (1 = 100%), or `undefined` if unparseable.
 */
export function parseOoxmlPercent(value: unknown): number | undefined {
	if (value === undefined || value === null || value === '') return undefined;
	if (typeof value === 'number') return Number.isFinite(value) ? value / 100000 : undefined;
	const text = typeof value === 'string' ? value.trim() : String(value).trim();
	if (!text) return undefined;
	const divisor = percentDivisorFor(text);
	const magnitude = Number.parseFloat(divisor === 100 ? text.slice(0, -1) : text);
	if (!Number.isFinite(magnitude)) {
		return undefined;
	}
	return magnitude / divisor;
}

/**
 * Parse an OOXML percentage value and return it as a normalised
 * fraction in [0, 1]. Both the transitional thousandths form (`50000`)
 * and the strict literal form (`50%`) are accepted.
 *
 * The result is clamped to [0, 1]; use {@link parseDrawingFraction}
 * when unclamped values are needed (e.g. `lumMod` > 100%).
 *
 * @param value - Raw attribute value from XML (string or number).
 * @returns Normalised fraction in [0, 1], or `undefined` if unparseable.
 */
export function parseDrawingPercent(value: unknown): number | undefined {
	const parsed = parseOoxmlPercent(value);
	return parsed === undefined ? undefined : clampUnitInterval(parsed);
}

// ---------------------------------------------------------------------------
// scRGB companding
// ---------------------------------------------------------------------------

/**
 * Convert a single scRGB linear-light channel (as a fraction, where `1` =
 * 100%) to an 8-bit sRGB value in [0, 255] by applying the IEC 61966-2-1
 * gamma companding (linear -> sRGB).
 *
 * `a:scrgbClr` channels are linear-light, so treating them directly as sRGB
 * (the historical behaviour) over-darkens mid-tones (e.g. 50% linear became
 * `#80`, whereas the correct companded value is `#BC`). Values outside
 * [0, 1] are clamped to the displayable range (8-bit output cannot represent
 * the >100% HDR values scRGB permits).
 *
 * @param linear - Linear-light channel fraction (typically [0, 1]).
 * @returns Companded sRGB channel value in [0, 255].
 */
export function scrgbLinearToSrgb8(linear: number): number {
	const l = Math.min(1, Math.max(0, linear));
	const companded = l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055;
	return Math.min(255, Math.max(0, Math.round(companded * 255)));
}

// ---------------------------------------------------------------------------
// Hex helper
// ---------------------------------------------------------------------------

const HEX_BYTES: readonly string[] = Array.from({ length: 256 }, (_, i) =>
	i.toString(16).padStart(2, '0').toUpperCase(),
);

/**
 * Convert a numeric colour channel value (0-255) to a two-character
 * uppercase hex string. Values outside [0, 255] are clamped.
 *
 * @param value - Colour channel value.
 * @returns Two-character uppercase hex string (e.g. `"0A"`, `"FF"`).
 */
export function toHex(value: number): string {
	const clamped = Math.min(255, Math.max(0, Math.round(value)));
	return HEX_BYTES[clamped] ?? '00';
}

// ---------------------------------------------------------------------------
// RGB ↔ HSL conversion utilities
// ---------------------------------------------------------------------------

/**
 * Represents a colour in the HSL (Hue, Saturation, Lightness) colour space.
 */
export interface HslColor {
	/** Hue in degrees [0, 360). */
	h: number;
	/** Saturation [0, 1]. */
	s: number;
	/** Lightness [0, 1]. */
	l: number;
}

/**
 * Convert an RGB colour (each channel 0-255) to HSL.
 *
 * Uses the standard algorithm:
 *  1. Normalise RGB channels to [0, 1].
 *  2. Find min/max channels and their delta.
 *  3. Lightness = average of min and max.
 *  4. Saturation depends on lightness and delta.
 *  5. Hue is derived from which channel is dominant.
 *
 * @param r - Red channel (0-255).
 * @param g - Green channel (0-255).
 * @param b - Blue channel (0-255).
 * @returns HSL colour with h in [0, 360), s and l in [0, 1].
 */
export function rgbToHsl(r: number, g: number, b: number): HslColor {
	// Normalise channels to [0, 1]
	const rN = r / 255;
	const gN = g / 255;
	const bN = b / 255;

	const cMax = Math.max(rN, gN, bN);
	const cMin = Math.min(rN, gN, bN);
	const delta = cMax - cMin;

	// Lightness is the midpoint of the min and max channels
	const l = (cMax + cMin) / 2;

	// Saturation depends on delta and lightness
	let s = 0;
	if (delta !== 0) {
		s = delta / (1 - Math.abs(2 * l - 1));
	}

	// Hue is determined by which channel is the maximum
	let h = 0;
	if (delta !== 0) {
		if (cMax === rN) {
			h = 60 * (((gN - bN) / delta) % 6);
		} else if (cMax === gN) {
			h = 60 * ((bN - rN) / delta + 2);
		} else {
			h = 60 * ((rN - gN) / delta + 4);
		}
	}
	// Ensure hue is in [0, 360)
	if (h < 0) {
		h += 360;
	}

	return { h, s: clampUnitInterval(s), l: clampUnitInterval(l) };
}

/**
 * Convert an HSL colour back to RGB (each channel 0-255).
 *
 * Uses the standard HSL-to-RGB algorithm with chroma, secondary
 * component, and match value. The hue determines which 60-degree
 * sector of the colour wheel the colour falls in.
 *
 * @param h - Hue in degrees (will be normalised to [0, 360)).
 * @param s - Saturation in [0, 1].
 * @param l - Lightness in [0, 1].
 * @returns An object with `r`, `g`, `b` channels (0-255 each).
 */
export function hslToRgb(
	h: number,
	s: number,
	l: number,
	roundChannel: (value: number) => number = Math.round,
	options?: { clampSaturation?: boolean },
): { r: number; g: number; b: number } {
	// Native gradient transforms can temporarily exceed the sRGB gamut before shading.
	const sC = options?.clampSaturation === false ? s : clampUnitInterval(s);
	const lC = clampUnitInterval(l);
	// Normalise hue to [0, 360) handling negative values
	const hN = ((h % 360) + 360) % 360;

	// Chroma: the "colourfulness" component
	const c = (1 - Math.abs(2 * lC - 1)) * sC;
	// Secondary component based on hue sector
	const x = c * (1 - Math.abs(((hN / 60) % 2) - 1));
	// Match value to shift from chroma space to RGB
	const m = lC - c / 2;

	// Select the RGB prime values based on the 60-degree hue sector
	let rP = 0;
	let gP = 0;
	let bP = 0;

	if (hN < 60) {
		rP = c;
		gP = x;
		bP = 0;
	} else if (hN < 120) {
		rP = x;
		gP = c;
		bP = 0;
	} else if (hN < 180) {
		rP = 0;
		gP = c;
		bP = x;
	} else if (hN < 240) {
		rP = 0;
		gP = x;
		bP = c;
	} else if (hN < 300) {
		rP = x;
		gP = 0;
		bP = c;
	} else {
		rP = c;
		gP = 0;
		bP = x;
	}

	return {
		r: roundChannel((rP + m) * 255),
		g: roundChannel((gP + m) * 255),
		b: roundChannel((bP + m) * 255),
	};
}

// ---------------------------------------------------------------------------
// Additional OOXML value parsers
// ---------------------------------------------------------------------------

/**
 * Parse an OOXML percentage value as a fraction.
 * Unlike {@link parseDrawingPercent}, this does **not** clamp to [0, 1],
 * allowing mod values above 100 % and negative offset values.
 *
 * This is needed for colour transforms like `lumMod` (which can exceed
 * 100%) and `satOff` / `lumOff` (which can be negative).
 *
 * @param value - Raw attribute value from XML.
 * @returns Unclamped fraction, or `undefined` if unparseable.
 */
export function parseDrawingFraction(value: unknown): number | undefined {
	return parseOoxmlPercent(value);
}

/**
 * Parse an OOXML angle value given in 60 000ths of a degree and return
 * the result in degrees (e.g. `5400000` becomes `90`).
 *
 * OOXML stores angles as positive integers in 60 000ths of a degree
 * to avoid floating-point issues in the XML representation.
 *
 * @param value - Raw attribute value from XML.
 * @returns Angle in degrees, or `undefined` if unparseable.
 */
export function parseDrawingHueDegrees(value: unknown): number | undefined {
	const parsed = Number.parseFloat(String(value ?? '').trim());
	if (!Number.isFinite(parsed)) {
		return undefined;
	}
	return parsed / 60000;
}
