// The DrawingML colour transforms (ECMA-376 Part 1, 20.1.2.3) in the fixed order PowerPoint
// applies them, over 8-bit sRGB channels. Moved from the pptx colour codec so every format resolves
// a transform list the same way; `ordered-color-transforms.ts` is the document-order variant.
import {
	clampUnitInterval,
	hslToRgb,
	parseDrawingFraction,
	parseDrawingHueDegrees,
	parseDrawingPercent,
	rgbToHsl,
} from '../color/index';
import { linearToSrgb255, srgb255ToLinear } from '../color/color-linear';
import type { DrawingColor } from './types';

/** The transforms {@link applyDrawingColorTransformList} applies; any other name is reported. */
export const APPLIED_COLOR_TRANSFORMS: ReadonlySet<string> = new Set([
	'alpha',
	'alphaMod',
	'alphaOff',
	'gamma',
	'invGamma',
	'comp',
	'inv',
	'gray',
	'shade',
	'tint',
	'hue',
	'hueMod',
	'hueOff',
	'sat',
	'satMod',
	'satOff',
	'lum',
	'lumMod',
	'lumOff',
	'red',
	'redMod',
	'redOff',
	'green',
	'greenMod',
	'greenOff',
	'blue',
	'blueMod',
	'blueOff',
]);

/** IEC 61966-2-1 transfer function, linear to companded, one 8-bit channel. */
function gammaEncode(channel: number): number {
	const linear = clampUnitInterval(channel / 255);
	const companded = linear <= 0.0031308 ? 12.92 * linear : 1.055 * linear ** (1 / 2.4) - 0.055;
	return Math.min(255, Math.max(0, Math.round(companded * 255)));
}

/** IEC 61966-2-1 transfer function, companded to linear, one 8-bit channel. */
function gammaDecode(channel: number): number {
	const companded = clampUnitInterval(channel / 255);
	const linear = companded <= 0.04045 ? companded / 12.92 : ((companded + 0.055) / 1.055) ** 2.4;
	return Math.min(255, Math.max(0, Math.round(linear * 255)));
}

const byte = (value: number) => Math.min(255, Math.max(0, Math.round(value)));

/** One RGB channel's absolute, modulation and offset transforms (`red`, `redMod`, `redOff`). */
function applyChannelTransforms(
	channel: number,
	absRaw: string | undefined,
	modRaw: string | undefined,
	offRaw: string | undefined,
): number {
	let value = channel;
	if (absRaw !== undefined) {
		const absolute = parseDrawingFraction(absRaw);
		if (absolute !== undefined) value = Math.round(clampUnitInterval(absolute) * 255);
	}
	if (modRaw !== undefined) {
		const mod = parseDrawingFraction(modRaw);
		if (mod !== undefined) value = byte(value * mod);
	}
	if (offRaw !== undefined) {
		const off = parseDrawingFraction(offRaw);
		if (off !== undefined) value = byte(value + 255 * off);
	}
	return value;
}

/**
 * Applies a transform list to 8-bit sRGB channels in PowerPoint's fixed order: gamma, structural
 * (`comp`, `inv`, `gray`), `shade` and `tint` mixed in linear light, one HSL round trip, the RGB
 * channel transforms, then alpha. Each transform is read once (the first of its name).
 */
export function applyDrawingColorTransformList(
	channels: { r: number; g: number; b: number },
	transforms: DrawingColor['transforms'],
	options?: { hslRounding?: 'nearest' | 'halfDown' },
): { r: number; g: number; b: number; alpha: number } {
	let { r, g, b } = channels;
	const len = transforms.length;
	if (len === 0) return { r, g, b, alpha: 1 };

	let hasGamma = false;
	let hasInvGamma = false;
	let hasComp = false;
	let hasInv = false;
	let hasGray = false;
	let hasHsl = false;
	let hasRgb = false;
	let hasAlpha = false;

	let shadeRaw: string | undefined;
	let tintRaw: string | undefined;
	let hueRaw: string | undefined;
	let hueModRaw: string | undefined;
	let hueOffRaw: string | undefined;
	let satRaw: string | undefined;
	let satModRaw: string | undefined;
	let satOffRaw: string | undefined;
	let lumRaw: string | undefined;
	let lumModRaw: string | undefined;
	let lumOffRaw: string | undefined;
	let redRaw: string | undefined;
	let redModRaw: string | undefined;
	let redOffRaw: string | undefined;
	let greenRaw: string | undefined;
	let greenModRaw: string | undefined;
	let greenOffRaw: string | undefined;
	let blueRaw: string | undefined;
	let blueModRaw: string | undefined;
	let blueOffRaw: string | undefined;
	let alphaRaw: string | undefined;
	let alphaModRaw: string | undefined;
	let alphaOffRaw: string | undefined;

	for (let i = 0; i < len; i++) {
		const entry = transforms[i]!;
		switch (entry.name) {
			case 'gamma':
				hasGamma = true;
				break;
			case 'invGamma':
				hasInvGamma = true;
				break;
			case 'comp':
				hasComp = true;
				break;
			case 'inv':
				hasInv = true;
				break;
			case 'gray':
				hasGray = true;
				break;
			case 'shade':
				if (shadeRaw === undefined) shadeRaw = entry.value;
				break;
			case 'tint':
				if (tintRaw === undefined) tintRaw = entry.value;
				break;
			case 'hue':
				hasHsl = true;
				if (hueRaw === undefined) hueRaw = entry.value;
				break;
			case 'hueMod':
				hasHsl = true;
				if (hueModRaw === undefined) hueModRaw = entry.value;
				break;
			case 'hueOff':
				hasHsl = true;
				if (hueOffRaw === undefined) hueOffRaw = entry.value;
				break;
			case 'sat':
				hasHsl = true;
				if (satRaw === undefined) satRaw = entry.value;
				break;
			case 'satMod':
				hasHsl = true;
				if (satModRaw === undefined) satModRaw = entry.value;
				break;
			case 'satOff':
				hasHsl = true;
				if (satOffRaw === undefined) satOffRaw = entry.value;
				break;
			case 'lum':
				hasHsl = true;
				if (lumRaw === undefined) lumRaw = entry.value;
				break;
			case 'lumMod':
				hasHsl = true;
				if (lumModRaw === undefined) lumModRaw = entry.value;
				break;
			case 'lumOff':
				hasHsl = true;
				if (lumOffRaw === undefined) lumOffRaw = entry.value;
				break;
			case 'red':
				hasRgb = true;
				if (redRaw === undefined) redRaw = entry.value;
				break;
			case 'redMod':
				hasRgb = true;
				if (redModRaw === undefined) redModRaw = entry.value;
				break;
			case 'redOff':
				hasRgb = true;
				if (redOffRaw === undefined) redOffRaw = entry.value;
				break;
			case 'green':
				hasRgb = true;
				if (greenRaw === undefined) greenRaw = entry.value;
				break;
			case 'greenMod':
				hasRgb = true;
				if (greenModRaw === undefined) greenModRaw = entry.value;
				break;
			case 'greenOff':
				hasRgb = true;
				if (greenOffRaw === undefined) greenOffRaw = entry.value;
				break;
			case 'blue':
				hasRgb = true;
				if (blueRaw === undefined) blueRaw = entry.value;
				break;
			case 'blueMod':
				hasRgb = true;
				if (blueModRaw === undefined) blueModRaw = entry.value;
				break;
			case 'blueOff':
				hasRgb = true;
				if (blueOffRaw === undefined) blueOffRaw = entry.value;
				break;
			case 'alpha':
				hasAlpha = true;
				if (alphaRaw === undefined) alphaRaw = entry.value;
				break;
			case 'alphaMod':
				hasAlpha = true;
				if (alphaModRaw === undefined) alphaModRaw = entry.value;
				break;
			case 'alphaOff':
				hasAlpha = true;
				if (alphaOffRaw === undefined) alphaOffRaw = entry.value;
				break;
		}
	}

	if (hasGamma) [r, g, b] = [gammaEncode(r), gammaEncode(g), gammaEncode(b)];
	if (hasInvGamma) [r, g, b] = [gammaDecode(r), gammaDecode(g), gammaDecode(b)];
	if (hasComp) {
		const hsl = rgbToHsl(r, g, b);
		({ r, g, b } = hslToRgb((hsl.h + 180) % 360, hsl.s, hsl.l));
	}
	if (hasInv) [r, g, b] = [255 - r, 255 - g, 255 - b];
	if (hasGray) r = g = b = Math.round(0.299 * r + 0.587 * g + 0.114 * b);

	if (shadeRaw !== undefined) {
		const shade = parseDrawingPercent(shadeRaw);
		if (shade !== undefined) {
			r = linearToSrgb255(srgb255ToLinear(r) * shade);
			g = linearToSrgb255(srgb255ToLinear(g) * shade);
			b = linearToSrgb255(srgb255ToLinear(b) * shade);
		}
	}
	if (tintRaw !== undefined) {
		const tint = parseDrawingPercent(tintRaw);
		if (tint !== undefined) {
			r = linearToSrgb255(1 - (1 - srgb255ToLinear(r)) * tint);
			g = linearToSrgb255(1 - (1 - srgb255ToLinear(g)) * tint);
			b = linearToSrgb255(1 - (1 - srgb255ToLinear(b)) * tint);
		}
	}

	if (hasHsl) {
		const hsl = rgbToHsl(r, g, b);
		const wrap = (degrees: number) => ((degrees % 360) + 360) % 360;
		if (hueRaw !== undefined) {
			const hueAbs = parseDrawingHueDegrees(hueRaw);
			if (hueAbs !== undefined) hsl.h = wrap(hueAbs);
		}
		if (hueModRaw !== undefined) {
			const hueMod = parseDrawingFraction(hueModRaw);
			if (hueMod !== undefined) hsl.h = wrap(hsl.h * hueMod);
		}
		if (hueOffRaw !== undefined) {
			const hueOff = parseDrawingHueDegrees(hueOffRaw);
			if (hueOff !== undefined) hsl.h = wrap(hsl.h + hueOff);
		}
		if (satRaw !== undefined) {
			const satAbs = parseDrawingFraction(satRaw);
			if (satAbs !== undefined) hsl.s = clampUnitInterval(satAbs);
		}
		if (satModRaw !== undefined) {
			const satMod = parseDrawingFraction(satModRaw);
			if (satMod !== undefined) hsl.s = clampUnitInterval(hsl.s * satMod);
		}
		if (satOffRaw !== undefined) {
			const satOff = parseDrawingFraction(satOffRaw);
			if (satOff !== undefined) hsl.s = clampUnitInterval(hsl.s + satOff);
		}
		if (lumRaw !== undefined) {
			const lumAbs = parseDrawingFraction(lumRaw);
			if (lumAbs !== undefined) hsl.l = clampUnitInterval(lumAbs);
		}
		if (lumModRaw !== undefined) {
			const lumMod = parseDrawingFraction(lumModRaw);
			if (lumMod !== undefined) hsl.l = clampUnitInterval(hsl.l * lumMod);
		}
		if (lumOffRaw !== undefined) {
			const lumOff = parseDrawingFraction(lumOffRaw);
			if (lumOff !== undefined) hsl.l = clampUnitInterval(hsl.l + lumOff);
		}
		// Excel chart text rounds half-channel HSL ties downward (native 50% gray is #7F7F7F).
		const round =
			options?.hslRounding === 'halfDown' ? (value: number) => Math.ceil(value - 0.5) : Math.round;
		({ r, g, b } = hslToRgb(hsl.h, hsl.s, hsl.l, round));
	}

	if (hasRgb) {
		r = applyChannelTransforms(r, redRaw, redModRaw, redOffRaw);
		g = applyChannelTransforms(g, greenRaw, greenModRaw, greenOffRaw);
		b = applyChannelTransforms(b, blueRaw, blueModRaw, blueOffRaw);
	}

	let alpha = 1;
	if (hasAlpha) {
		if (alphaRaw !== undefined) alpha = parseDrawingPercent(alphaRaw) ?? 1;
		if (alphaModRaw !== undefined) {
			const alphaMod = parseDrawingFraction(alphaModRaw);
			if (alphaMod !== undefined) alpha = clampUnitInterval(alpha * alphaMod);
		}
		if (alphaOffRaw !== undefined) {
			const alphaOff = parseDrawingFraction(alphaOffRaw);
			if (alphaOff !== undefined) alpha = clampUnitInterval(alpha + alphaOff);
		}
	}

	return { r, g, b, alpha };
}

/**
 * The opacity (0..1) a transform list gives: `alpha` (default 1), then `alphaMod`, then
 * `alphaOff`, each clamped, the first of each name. This is the alpha the resolver returns.
 */
export function drawingColorAlpha(transforms: DrawingColor['transforms']): number {
	if (transforms.length === 0) return 1;
	let alphaRaw: string | undefined;
	let alphaModRaw: string | undefined;
	let alphaOffRaw: string | undefined;
	for (let i = 0; i < transforms.length; i++) {
		const entry = transforms[i]!;
		if (entry.name === 'alpha' && alphaRaw === undefined) alphaRaw = entry.value;
		else if (entry.name === 'alphaMod' && alphaModRaw === undefined) alphaModRaw = entry.value;
		else if (entry.name === 'alphaOff' && alphaOffRaw === undefined) alphaOffRaw = entry.value;
	}
	let alpha = alphaRaw !== undefined ? (parseDrawingPercent(alphaRaw) ?? 1) : 1;
	if (alphaModRaw !== undefined) {
		const alphaMod = parseDrawingFraction(alphaModRaw);
		if (alphaMod !== undefined) alpha = clampUnitInterval(alpha * alphaMod);
	}
	if (alphaOffRaw !== undefined) {
		const alphaOff = parseDrawingFraction(alphaOffRaw);
		if (alphaOff !== undefined) alpha = clampUnitInterval(alpha + alphaOff);
	}
	return alpha;
}

/**
 * {@link drawingColorAlpha} when the list declares an alpha transform with a readable value;
 * `undefined` when it declares none (the colour inherits whatever opacity its consumer applies).
 */
export function declaredDrawingColorAlpha(
	transforms: DrawingColor['transforms'],
): number | undefined {
	if (transforms.length === 0) return undefined;
	let alphaRaw: string | undefined;
	let alphaModRaw: string | undefined;
	let alphaOffRaw: string | undefined;
	for (let i = 0; i < transforms.length; i++) {
		const entry = transforms[i]!;
		if (entry.name === 'alpha' && alphaRaw === undefined) alphaRaw = entry.value;
		else if (entry.name === 'alphaMod' && alphaModRaw === undefined) alphaModRaw = entry.value;
		else if (entry.name === 'alphaOff' && alphaOffRaw === undefined) alphaOffRaw = entry.value;
	}
	const declared =
		(alphaRaw !== undefined && parseDrawingFraction(alphaRaw) !== undefined) ||
		(alphaModRaw !== undefined && parseDrawingFraction(alphaModRaw) !== undefined) ||
		(alphaOffRaw !== undefined && parseDrawingFraction(alphaOffRaw) !== undefined);
	if (!declared) return undefined;
	let alpha = alphaRaw !== undefined ? (parseDrawingPercent(alphaRaw) ?? 1) : 1;
	if (alphaModRaw !== undefined) {
		const alphaMod = parseDrawingFraction(alphaModRaw);
		if (alphaMod !== undefined) alpha = clampUnitInterval(alpha * alphaMod);
	}
	if (alphaOffRaw !== undefined) {
		const alphaOff = parseDrawingFraction(alphaOffRaw);
		if (alphaOff !== undefined) alpha = clampUnitInterval(alpha + alphaOff);
	}
	return alpha;
}
