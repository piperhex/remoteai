import {
	nextGroupName,
	drawingHasSharedMember,
	canGroupDrawings,
	canRegroupDrawings,
	canReorderGroupChild,
	canRotateDrawing,
	canUngroupDrawing,
	editing,
	icon,
	target,
	viewing,
	type Command,
	type DrawingAlignment,
	type EditorContext,
} from 'ooxml-core/xlsx/ui';
import {
	selectGroupChild,
	selectedDrawings,
	selectedGroupChild,
	setDrawingSelection,
} from '../drawing-selection';
import { toggleSelectionPane } from '../selection-pane';

export const ALIGNMENTS: ReadonlyArray<readonly [DrawingAlignment, string]> = [
	['left', 'Align Left'],
	['center', 'Align Center'],
	['right', 'Align Right'],
	['top', 'Align Top'],
	['middle', 'Align Middle'],
	['bottom', 'Align Bottom'],
];

const primary = (ctx: EditorContext) => selectedDrawings(ctx).at(-1);
const locked = 'objects';
/** Excel turns and flips only when every selected drawing can be (a chart cannot). */
const hasTransformableSelection = (ctx: EditorContext) => {
	const sheet = target(ctx)?.ws;
	const selected = selectedDrawings(ctx);
	return selected.length > 0 && selected.every((index) => canRotateDrawing(sheet?.drawings[index]));
};
const SHARED_CHART =
	'Charts and pictures cannot be grouped or ungrouped while the workbook is shared.';
/** Group members are not shared in collaboration, so a chart or picture moved into or out of one would vanish for peers. */
const sharedChart = (ctx: EditorContext, selected: readonly number[]) => {
	if (!ctx.collaborationActive?.()) return false;
	const sheet = target(ctx)?.ws;
	return selected.some((index) => drawingHasSharedMember(sheet?.drawings[index]));
};
const ROTATE_UNAVAILABLE =
	'Select pictures, shapes or groups to rotate or flip. Charts, SmartArt and form controls cannot be rotated.';

export function arrangeCommands(): Command[] {
	return [
		...(
			[
				[1, 'forward', 'Bring Forward'],
				[-1, 'backward', 'Send Backward'],
			] as const
		).map(([direction, id, label]) =>
			editing({
				id: 'arrange.' + id,
				label,
				icon: icon(direction === 1 ? 'bringForward' : 'sendBackward'),
				unavailable: 'Select one object with another object in that direction.',
				lock: locked,
				enabled: (ctx) => {
					const t = target(ctx);
					const child = selectedGroupChild(ctx);
					if (child)
						return canReorderGroupChild(t?.ws.drawings[child.drawing], child.path, direction);
					const index = primary(ctx);
					return (
						index !== undefined &&
						selectedDrawings(ctx).length === 1 &&
						!!t?.ws.drawings[index + direction]
					);
				},
				run: (ctx) => {
					const t = target(ctx);
					const child = selectedGroupChild(ctx);
					if (t && child) {
						selectGroupChild(
							ctx,
							child.drawing,
							t.session.reorderGroupChild(t.sheet, child.drawing, child.path, direction),
						);
						return;
					}
					const index = primary(ctx);
					if (t && index !== undefined)
						setDrawingSelection(ctx, [t.session.reorderDrawing(t.sheet, index, direction)]);
				},
			}),
		),
		viewing({
			id: 'arrange.selection-pane',
			label: 'Selection Pane',
			icon: icon('selectionPane'),
			run: (ctx) => toggleSelectionPane(ctx),
		}),
		...ALIGNMENTS.map(([alignment, label]) =>
			editing({
				id: 'arrange.align-' + alignment,
				label,
				lock: locked,
				unavailable: 'Select at least two objects to align.',
				enabled: (ctx) => {
					const sheet = target(ctx)?.ws;
					return (
						selectedDrawings(ctx).filter((index) => {
							const drawing = sheet?.drawings[index];
							return drawing && drawing.kind !== 'formControl';
						}).length >= 2
					);
				},
				run: (ctx) => {
					const t = target(ctx);
					if (t) t.session.alignDrawings(t.sheet, selectedDrawings(ctx), alignment);
				},
			}),
		),
		editing({
			id: 'arrange.group',
			label: 'Group',
			lock: locked,
			unavailable: (ctx) =>
				sharedChart(ctx, selectedDrawings(ctx))
					? SHARED_CHART
					: 'Select at least two drawings to group.',
			enabled: (ctx) => {
				const t = target(ctx);
				return (
					!!t &&
					canGroupDrawings(t.ws, selectedDrawings(ctx)) &&
					!sharedChart(ctx, selectedDrawings(ctx))
				);
			},
			run: (ctx) => {
				const t = target(ctx);
				if (!t) return;
				const index = t.session.groupDrawings(
					t.sheet,
					selectedDrawings(ctx),
					nextGroupName(t.ws, ctx.t('Group')),
				);
				if (index !== undefined) setDrawingSelection(ctx, [index]);
			},
		}),
		editing({
			id: 'arrange.regroup',
			label: 'Regroup',
			lock: locked,
			unavailable: 'Select the drawings you just ungrouped to regroup them.',
			enabled: (ctx) => {
				const t = target(ctx);
				const workbook = ctx.workbook();
				return !!t && !!workbook && canRegroupDrawings(workbook, t.sheet, selectedDrawings(ctx));
			},
			run: (ctx) => {
				const t = target(ctx);
				if (!t) return;
				const index = t.session.regroupDrawings(t.sheet, selectedDrawings(ctx));
				if (index !== undefined) setDrawingSelection(ctx, [index]);
			},
		}),
		editing({
			id: 'arrange.ungroup',
			label: 'Ungroup',
			lock: locked,
			unavailable: (ctx) =>
				sharedChart(ctx, selectedDrawings(ctx)) ? SHARED_CHART : 'Select a group to ungroup.',
			enabled: (ctx) => {
				const index = primary(ctx);
				return (
					index !== undefined &&
					!sharedChart(ctx, selectedDrawings(ctx)) &&
					selectedDrawings(ctx).length === 1 &&
					canUngroupDrawing(target(ctx)?.ws.drawings[index])
				);
			},
			run: (ctx) => {
				const t = target(ctx);
				const index = primary(ctx);
				if (t && index !== undefined)
					setDrawingSelection(ctx, t.session.ungroupDrawing(t.sheet, index));
			},
		}),
		...(
			[
				[90, 'right', 'Rotate Right 90°'],
				[-90, 'left', 'Rotate Left 90°'],
			] as const
		).map(([degrees, id, label]) =>
			editing({
				id: 'arrange.rotate-' + id,
				label,
				lock: locked,
				unavailable: ROTATE_UNAVAILABLE,
				enabled: hasTransformableSelection,
				run: (ctx) => {
					const t = target(ctx);
					if (!t) return;
					t.session.batch(label, () => {
						for (const index of selectedDrawings(ctx))
							t.session.rotateDrawing(t.sheet, index, degrees);
					});
				},
			}),
		),
		...(
			[
				['horizontal', 'Flip Horizontal'],
				['vertical', 'Flip Vertical'],
			] as const
		).map(([axis, label]) =>
			editing({
				id: 'arrange.flip-' + axis,
				label,
				lock: locked,
				unavailable: ROTATE_UNAVAILABLE,
				enabled: hasTransformableSelection,
				run: (ctx) => {
					const t = target(ctx);
					if (!t) return;
					t.session.batch(label, () => {
						for (const index of selectedDrawings(ctx)) t.session.flipDrawing(t.sheet, index, axis);
					});
				},
			}),
		),
	];
}
