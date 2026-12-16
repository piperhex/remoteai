// Page Layout > Themes > Effects: the Office theme effect schemes (`a:fmtScheme`). The names are
// tiny and load with the ribbon; the captured schemes load only when the gallery opens or a
// preset is applied, so they never weigh on the Excel route.
import { resolveDrawingColor } from '../../../../drawingml/drawing-color';
import type { ThemeFormatScheme } from '../../../../drawingml/format-scheme';
import {
	THEME_EFFECT_NAMES,
	type ThemeEffectPresetName,
} from '../../../../drawingml/theme-effect-names';
import type { EditorContext } from '../../context';
import type { RibbonGalleryItem } from '../parts';

const loadPresets = () => import('../../../../drawingml/theme-effect-presets');

const isPresetName = (name: unknown): name is ThemeEffectPresetName =>
	THEME_EFFECT_NAMES.some((preset) => preset === name);

/** The captured format scheme of a built-in effect preset, or undefined for an unknown name. */
export async function loadThemeEffectPreset(name: unknown): Promise<ThemeFormatScheme | undefined> {
	if (!isPresetName(name)) return undefined;
	const { THEME_EFFECT_PRESETS } = await loadPresets();
	return THEME_EFFECT_PRESETS.find((preset) => preset.name === name)?.formatScheme;
}

const px = (emu = 0): number => Math.min(6, Math.max(0, emu / 9525));
const fixed = (value: number): string => value.toFixed(2);

/** Three swatches painted with the scheme's line widths and its subtle, moderate, intense effects. */
export function themeEffectPreviewSvg(
	scheme: ThemeFormatScheme,
	accent: string,
	idPrefix = 'xl-theme-fx',
): string {
	const filters: string[] = [];
	const shapes = [0, 1, 2].map((tier) => {
		const line = scheme.lineStyles[tier];
		const stroke = Math.min(4, Math.max(0.5, px(line?.widthEmu ?? 9525)));
		const parts: string[] = [];
		for (const effect of scheme.effectStyles[tier]?.effects?.effects ?? []) {
			const paint =
				'color' in effect && effect.color
					? resolveDrawingColor(effect.color, { scheme: () => accent })
					: undefined;
			const color = paint?.hex ?? '#000000';
			const opacity = fixed(paint?.alpha ?? 0.4);
			switch (effect.kind) {
				case 'outerShadow': {
					const angle = ((effect.directionAngle ?? 5400000) / 10800000) * Math.PI;
					const distance = px(effect.distanceEmu);
					parts.push(
						`<feDropShadow dx="${fixed(Math.cos(angle) * distance)}" dy="${fixed(Math.sin(angle) * distance)}" stdDeviation="${fixed(px(effect.blurRadiusEmu) / 2)}" flood-color="${color}" flood-opacity="${opacity}"/>`,
					);
					break;
				}
				case 'glow':
					parts.push(
						`<feDropShadow dx="0" dy="0" stdDeviation="${fixed(px(effect.radiusEmu) / 2)}" flood-color="${color}" flood-opacity="${opacity}"/>`,
					);
					break;
				case 'softEdge':
					parts.push(`<feGaussianBlur stdDeviation="${fixed(px(effect.radiusEmu) / 4)}"/>`);
					break;
			}
		}
		const id = `${idPrefix}-${tier}`;
		if (parts.length)
			filters.push(
				`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%">${parts.join('')}</filter>`,
			);
		const filter = parts.length ? ` filter="url(#${id})"` : '';
		return `<rect x="${6 + tier * 22}" y="9" width="16" height="16" rx="3" fill="${accent}" fill-opacity="0.7" stroke="${accent}" stroke-width="${fixed(stroke)}"${filter}/>`;
	});
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 76 34" width="76" height="34">` +
		`<defs>${filters.join('')}</defs>${shapes.join('')}</svg>`
	);
}

const accentOf = (ctx: EditorContext): string => {
	const raw = ctx.workbook()?.theme.colors[4] ?? '4472C4';
	return `#${/^[0-9A-Fa-f]{6}$/.test(raw.slice(-6)) ? raw.slice(-6) : '4472C4'}`;
};

/** Gallery items for Page Layout > Themes > Effects, without previews (names only). */
export function themeEffectItems(ctx: EditorContext): RibbonGalleryItem[] {
	if (!ctx.workbook()) return [];
	return THEME_EFFECT_NAMES.map((name) => ({ id: name, label: name }));
}

/** Gallery items for Page Layout > Themes > Effects with previews, loading the schemes. */
export async function loadThemeEffectItems(ctx: EditorContext): Promise<RibbonGalleryItem[]> {
	if (!ctx.workbook()) return [];
	const { THEME_EFFECT_PRESETS } = await loadPresets();
	const accent = accentOf(ctx);
	return THEME_EFFECT_PRESETS.map(({ name, formatScheme }) => ({
		id: name,
		label: name,
		preview: themeEffectPreviewSvg(
			formatScheme,
			accent,
			`xl-theme-fx-${name.replace(/[^A-Za-z0-9]/g, '')}`,
		),
	}));
}
