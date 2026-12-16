import {
	PICTURE_STYLES,
	parseShapeStylePick,
	WORD_ART_STYLES,
	wordArtRgb,
} from 'ooxml-core/drawingml';
import { anchorToPixelBox, createGridMetrics, shapeColor } from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { checkbox, field, numberInput, textArea } from '../dialogs/fields';
import { showDialog } from '../dialogs/frame';
import type { DrawingFormatAction, FormatApply, FormatSelection } from './drawing-format';

export type FormatGuard = () => boolean;

const EFFECT_SLOTS = ['innerShadow', 'glow', 'softEdge', 'reflection'] as const;

/** A Shape Effects menu pick: the effect and its preset, or null to remove it. */
function isShapeEffectArg(
	arg: unknown,
): arg is { effect: (typeof EFFECT_SLOTS)[number]; preset: string | null } {
	if (!arg || typeof arg !== 'object') return false;
	const { effect, preset } = arg as Record<string, unknown>;
	return (
		EFFECT_SLOTS.some((slot) => slot === effect) && (preset === null || typeof preset === 'string')
	);
}

export function bounded(input: HTMLInputElement): number | undefined {
	const value = input.valueAsNumber;
	return Number.isFinite(value) && input.validity.valid ? value : undefined;
}

async function paint(
	ctx: EditorContext,
	label: string,
	initial: string | undefined,
	allowNone: boolean,
) {
	const color = ctx.host.ownerDocument.createElement('input');
	color.type = 'color';
	color.value = '#' + (wordArtRgb(initial?.replace(/^#/, '')) ?? '000000');
	const none = checkbox(ctx, 'None', allowNone && !initial);
	color.disabled = none.input.checked;
	none.input.addEventListener('change', () => {
		color.disabled = none.input.checked;
	});
	return showDialog(ctx, {
		name: 'drawing-color',
		heading: label,
		body: [field(ctx, 'Color', color), ...(allowNone ? [none.wrapper] : [])],
		submit: () => (none.input.checked ? null : color.value.slice(1)),
	});
}

const presetIndex = (arg: unknown) =>
	typeof arg === 'string' && /^\d{1,2}$/.test(arg) ? Number(arg) : -1;

export async function runDrawingFormat(
	ctx: EditorContext,
	selected: FormatSelection,
	live: FormatGuard,
	apply: FormatApply,
	id: DrawingFormatAction,
	arg: unknown,
): Promise<void> {
	const {
		current: { ws, sheet, session, workbook },
		drawing,
		index,
	} = selected;
	const model = selected.kind === 'shape' ? selected.shape : selected.drawing;
	const label = ctx.commands.get(id)?.label ?? '';
	switch (id) {
		case 'drawing.alt-text': {
			const input = textArea(ctx, model.description ?? '', 4);
			input.maxLength = 4096;
			await showDialog(ctx, {
				name: 'drawing-alt-text',
				heading: label,
				body: field(ctx, 'Description', input),
				submit: () => apply({ kind: 'altText', text: input.value }) || undefined,
			});
			return;
		}
		case 'drawing.size': {
			const box = anchorToPixelBox(ws, drawing.anchor, createGridMetrics(ws, { zoom: 100 }));
			const width = numberInput(ctx, Math.round(box.w), 4, 10000);
			const height = numberInput(ctx, Math.round(box.h), 4, 10000);
			await showDialog(ctx, {
				name: 'drawing-size',
				heading: label,
				body: [field(ctx, 'Width (px)', width), field(ctx, 'Height (px)', height)],
				submit: () => {
					const w = bounded(width),
						h = bounded(height);
					return (
						(w !== undefined && h !== undefined && apply({ kind: 'size', width: w, height: h })) ||
						undefined
					);
				},
			});
			return;
		}
		case 'drawing.shape-style': {
			const pick = typeof arg === 'string' ? parseShapeStylePick(arg) : undefined;
			if (pick) apply({ kind: 'shapeStyle', ...pick });
			return;
		}
		case 'picture.style': {
			if (typeof arg === 'string' && PICTURE_STYLES.some(({ key }) => key === arg))
				apply({ kind: 'pictureStyle', style: arg });
			return;
		}
		case 'drawing.edit-shape':
			if (typeof arg === 'string') apply({ kind: 'geometry', preset: arg });
			return;
		case 'drawing.shape-fill':
		case 'drawing.shape-outline':
		case 'picture.border': {
			const active =
				id === 'drawing.shape-fill' && selected.kind === 'shape'
					? selected.shape.fill
					: model.line?.fill;
			const initial =
				active?.kind === 'solid' ? shapeColor(active.color, workbook.theme) : undefined;
			const color = await paint(ctx, label, initial, true);
			if (color !== undefined)
				apply({ kind: id === 'drawing.shape-fill' ? 'fill' : 'outline', color });
			return;
		}
		case 'drawing.shape-effects':
		case 'picture.effects':
			if (typeof arg === 'boolean') apply({ kind: 'shadow', enabled: arg });
			else if (id === 'drawing.shape-effects' && isShapeEffectArg(arg))
				apply({ kind: 'shapeEffect', effect: arg.effect, preset: arg.preset });
			return;
		case 'picture.reset':
			apply({ kind: 'resetPicture' });
			return;
		case 'drawing.word-art-style':
		case 'drawing.text-fill':
		case 'drawing.text-outline':
		case 'drawing.text-effects': {
			if (selected.kind !== 'shape' || !selected.shape.wordArt || !selected.shape.text) return;
			const { wordArt: previous, text } = selected.shape;
			let style = { ...previous };
			if (id === 'drawing.word-art-style') {
				const preset = WORD_ART_STYLES[presetIndex(arg)];
				if (!preset) return;
				style = { ...preset, ...(previous.warp ? { warp: previous.warp } : {}) };
			} else if (id === 'drawing.text-effects') {
				if (arg === true) style.shadow = '404040';
				else if (arg === false) delete style.shadow;
				else return;
			} else {
				const isFill = id === 'drawing.text-fill';
				const color = await paint(ctx, label, isFill ? previous.fill : previous.outline, !isFill);
				if (color === undefined) return;
				const rgb = wordArtRgb(color);
				if (isFill && rgb) {
					style.fill = rgb;
					delete style.gradient;
				} else if (rgb) style.outline = rgb;
				else delete style.outline;
			}
			if (live()) session.editWordArt(sheet, index, { text: text.text, style });
			return;
		}
		default:
			if (selected.kind === 'picture') {
				const { runPictureAdjustment } = await import('./picture-adjustment');
				if (live()) await runPictureAdjustment(ctx, selected, live, apply, id, arg);
			}
	}
}
