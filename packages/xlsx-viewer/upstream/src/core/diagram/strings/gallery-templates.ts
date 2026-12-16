// A translated locale's Change Colors and SmartArt Styles gallery names, expanded from its
// templates over Office's built-in colour and quick-style definitions (see ./gallery.ts).
import { DIAGRAM_NATIVE_COLOR_ENTRIES, DIAGRAM_NATIVE_STYLE_ENTRIES } from '../catalogue-native';
import type { GalleryStrings } from './gallery';

const STYLE_IDS = [
	'simple1',
	'simple2',
	'simple3',
	'simple4',
	'simple5',
	'3d1',
	'3d2',
	'3d3',
	'3d4',
	'3d5',
	'3d6',
	'3d7',
	'3d8',
	'3d9',
] as const;

/** One locale's gallery dictionary; `{accent}`, `{n}`, `{from}` and `{to}` are placeholders. */
export interface GalleryTemplates {
	changeColors: string;
	smartArtStyles: string;
	mainScheme: string;
	colorful: string;
	/** A section heading, `Accent {n}`. */
	accent: string;
	bestMatch: string;
	threeD: string;
	dark1Outline: string;
	dark2Outline: string;
	dark2Fill: string;
	colorful1: string;
	colorfulRange: string;
	coloredOutline: string;
	coloredFill: string;
	gradientRange: string;
	gradientLoop: string;
	transparentGradientRange: string;
	styles: Record<(typeof STYLE_IDS)[number], string>;
}

const fill = (template: string, values: Record<string, number>): string =>
	template.replace(/\{(\w+)\}/gu, (match, name: string) => String(values[name] ?? match));

const COLOR_VARIANTS = [
	'coloredOutline',
	'coloredFill',
	'gradientRange',
	'gradientLoop',
	'transparentGradientRange',
] as const;
const MAIN_SCHEME: Readonly<Record<string, 'dark1Outline' | 'dark2Outline' | 'dark2Fill'>> = {
	accent0_1: 'dark1Outline',
	accent0_2: 'dark2Outline',
	accent0_3: 'dark2Fill',
};

function colorName(id: string, t: GalleryTemplates): string | undefined {
	const main = MAIN_SCHEME[id];
	if (main) return t[main];
	if (id === 'colorful1') return t.colorful1;
	const range = /^colorful(\d)$/u.exec(id);
	if (range) return fill(t.colorfulRange, { from: Number(range[1]), to: Number(range[1]) + 1 });
	const accent = /^accent(\d)_(\d)$/u.exec(id);
	const variant = accent ? COLOR_VARIANTS[Number(accent[2]) - 1] : undefined;
	return accent && variant ? fill(t[variant], { accent: Number(accent[1]) }) : undefined;
}

const isStyleId = (id: string): id is (typeof STYLE_IDS)[number] =>
	(STYLE_IDS as readonly string[]).includes(id);

/** A locale's gallery names, keyed by the English name each replaces. */
export function galleryStrings(t: GalleryTemplates): GalleryStrings {
	const out: Record<string, string> = {
		'Change Colors': t.changeColors,
		'SmartArt Styles': t.smartArtStyles,
		'Primary Theme Colors': t.mainScheme,
		Colorful: t.colorful,
		'Best Match for Document': t.bestMatch,
		'3-D': t.threeD,
	};
	for (let n = 1; n <= 6; n++) out[`Accent ${n}`] = fill(t.accent, { n });
	for (const entry of DIAGRAM_NATIVE_COLOR_ENTRIES) {
		const name = colorName(entry.id, t);
		if (name) out[entry.name] = name;
	}
	for (const entry of DIAGRAM_NATIVE_STYLE_ENTRIES)
		if (isStyleId(entry.id)) out[entry.name] = t.styles[entry.id];
	return out as GalleryStrings;
}
