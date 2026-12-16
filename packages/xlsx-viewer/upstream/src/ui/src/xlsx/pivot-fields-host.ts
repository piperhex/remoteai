import type {
	PivotArea,
	PivotAreaItem,
	PivotFieldLayout,
	PivotFieldResult,
	PivotTable,
	PivotFieldContext,
} from 'ooxml-core/xlsx';
import type { EditorContext, Target } from 'ooxml-core/xlsx/ui';

export type Dragged = Pick<PivotAreaItem, 'area' | 'index' | 'kind' | 'field'>;

/** What the checklist and the areas read: the report under the cell and its layout (or the deferred one). */
export interface PaneState {
	key: string;
	pivot: PivotTable;
	t: Target;
	layout: PivotFieldLayout;
	context: PivotFieldContext;
}

/** The pane as its checklist and area modules see it. */
export interface PaneHost {
	ctx: EditorContext;
	make<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K];
	state(): PaneState | undefined;
	/** Why editing is unavailable (translated), or undefined when the report can be edited. */
	reason(): string | undefined;
	areaName(area: PivotArea): string;
	commit(
		result: PivotFieldResult,
		message: string,
		focus?: { area: PivotArea; index: number },
	): void;
	say(message: string): void;
	dragged: Dragged | undefined;
}
