import type { EditorContext } from 'ooxml-core/xlsx/ui';

export function selectedDrawings(ctx: EditorContext): number[] {
	const selection = ctx.selection.get();
	if (selection.sheet !== ctx.activeSheet() || selection.drawing === undefined) return [];
	return selection.drawings ?? [selection.drawing];
}

export function setDrawingSelection(ctx: EditorContext, indices: number[]): void {
	ctx.selection.set({ drawing: indices.at(-1), drawings: indices });
}

export function selectDrawing(ctx: EditorContext, index: number, toggle: boolean): void {
	const current = toggle ? selectedDrawings(ctx) : [];
	setDrawingSelection(
		ctx,
		current.includes(index) ? current.filter((item) => item !== index) : [...current, index],
	);
}

/** The group child picked in the Selection Pane, while its group is the only selected drawing. */
export function selectedGroupChild(
	ctx: EditorContext,
): { drawing: number; path: number[] } | undefined {
	const selection = ctx.selection.get();
	const drawings = selectedDrawings(ctx);
	return selection.groupChild?.length && drawings.length === 1 && drawings[0] !== undefined
		? { drawing: drawings[0], path: selection.groupChild }
		: undefined;
}

export function selectGroupChild(ctx: EditorContext, drawing: number, path: number[]): void {
	ctx.selection.set({ drawing, drawings: [drawing], groupChild: path });
}
