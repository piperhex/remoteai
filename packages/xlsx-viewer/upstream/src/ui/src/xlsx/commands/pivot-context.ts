import {
	pivotColumnFields,
	pivotFilterConnections,
	calculatedItemFields,
	pivotHasSlicers,
	pivotRowFields,
	supportsPivotFormulaField,
	supportsPivotCondition,
	type PivotDisplayOptions,
	type PivotTable,
	type PivotTablePatch,
} from 'ooxml-core/xlsx';
import { icon, type Command, type EditorContext } from 'ooxml-core/xlsx/ui';
import { selectedPivot } from './pivots';
import { pivotEditing } from './pivot-availability';
import { pivotFieldsPaneOpen, togglePivotFieldsPane } from '../pivot-fields-pane-slot';

const selectedReason = 'Select an editable PivotTable.';
export const pivotConnection = (ctx: EditorContext) => {
	const selected = selectedPivot(ctx);
	return (
		!!selected && pivotHasSlicers(selected.t.workbook, selected.t.ws.sheetId, selected.pivot.name)
	);
};

export const pivotEdit = (
	command: Omit<Command, 'editing' | 'unavailable'> & { unavailable?: string },
): Command =>
	pivotEditing({
		icon: icon('table'),
		lock: 'objects',
		unavailable: selectedReason,
		...command,
		enabled: (ctx) => !!selectedPivot(ctx) && (command.enabled?.(ctx) ?? true),
	});

export function patchCommand(
	id: string,
	label: string,
	patch: (pivot: PivotTable) => Omit<PivotTablePatch, 'source'>,
	options: Pick<Command, 'checked' | 'enabled'> & { unavailable?: string } = {},
): Command {
	return pivotEdit({
		id: `pivot.${id}`,
		label,
		...options,
		run: (ctx) => {
			const selected = selectedPivot(ctx);
			if (selected)
				selected.t.session.updatePivotTable(
					selected.t.sheet,
					selected.pivot.name,
					patch(selected.pivot),
				);
		},
	});
}

function displayCommand(
	flag: keyof Omit<PivotDisplayOptions, 'style'>,
	id: string,
	label: string,
	fallback: boolean,
): Command {
	return patchCommand(
		id,
		label,
		(pivot) => ({ display: { [flag]: !(pivot.display?.[flag] ?? fallback) } }),
		{
			checked: (ctx) => selectedPivot(ctx)?.pivot.display?.[flag] ?? fallback,
		},
	);
}

export const multiRows = (ctx: EditorContext): boolean => {
	const pivot = selectedPivot(ctx)?.pivot;
	return !!pivot?.secondRowField && pivot.valuesAxis !== 'rows';
};

export function pivotAnalyzeCommands(): Command[] {
	const input = (id: 'name' | 'source' | 'move', label: string) =>
		pivotEdit({
			id: `pivot.${id}`,
			label,
			...(id === 'source'
				? {
						enabled: (ctx: EditorContext) => !pivotConnection(ctx),
						unavailable: 'Remove connected slicers and timelines before changing the source.',
					}
				: {}),
			run: async (ctx) => (await import('../dialogs/pivot-context')).openPivotInput(ctx, id),
		});
	return [
		input('name', 'PivotTable Name'),
		input('source', 'Change Data Source'),
		input('move', 'Move PivotTable'),
		{
			id: 'pivot.field-list',
			label: 'Field List',
			icon: icon('table'),
			unavailable: selectedReason,
			enabled: (ctx) => !!selectedPivot(ctx),
			checked: pivotFieldsPaneOpen,
			run: (ctx, opener) =>
				togglePivotFieldsPane(ctx, opener instanceof HTMLElement ? opener : undefined),
		},
		pivotEdit({
			id: 'pivot.refresh-all',
			label: 'Refresh All PivotTables',
			enabled: (ctx) =>
				!ctx
					.workbook()
					?.sheets.some((sheet) => sheet.pivotTables?.length && sheet.protection?.sheet),
			unavailable: 'Refresh All requires editable PivotTables on unprotected worksheets.',
			run: (ctx) => ctx.session()?.refreshAllPivotTables(),
		}),
		pivotEdit({
			id: 'pivot.clear-filters',
			label: 'Clear Filters',
			run: (ctx) => {
				const selected = selectedPivot(ctx);
				if (!selected) return;
				const { t, pivot } = selected;
				t.session.batch('Clear Filters', () => {
					for (const timeline of t.workbook.slicers?.timelineCaches ?? [])
						if (
							timeline.selection &&
							timeline.pivots.some((p) => p.tabId === t.ws.sheetId && p.name === pivot.name)
						)
							t.session.setTimelineSelection(timeline.name, null);
					t.session.updatePivotTable(t.sheet, pivot.name, {
						condition: null,
						moreConditions: [],
						itemFilters: [],
						pageFilter: pivot.pageFilter ? { field: pivot.pageFilter.field } : null,
					});
				});
			},
		}),
		{
			id: 'pivot.select',
			label: 'Entire PivotTable',
			icon: icon('table'),
			unavailable: selectedReason,
			enabled: (ctx) => !!selectedPivot(ctx),
			run: (ctx) => {
				const selected = selectedPivot(ctx);
				if (selected) {
					const { location } = selected.pivot;
					ctx.selection.set({
						ranges: [location],
						active: selected.t.active,
						anchor: location.start,
					});
				}
			},
		},
		...([true, false] as const).map((collapsed) =>
			patchCommand(
				collapsed ? 'collapse-field' : 'expand-field',
				collapsed ? 'Collapse Field' : 'Expand Field',
				() => ({ display: { collapsed } }),
				{
					enabled: (ctx) =>
						multiRows(ctx) && !!selectedPivot(ctx)?.pivot.display?.collapsed !== collapsed,
					unavailable: 'Select an expandable outer row field with Values on columns.',
				},
			),
		),
		displayCommand('showDrill', 'show-drill', '+/- Buttons', true),
		displayCommand('showHeaders', 'show-headers', 'Field Headers', true),
		pivotEdit({
			id: 'pivot.condition',
			label: 'Label and Value Filters',
			enabled: (ctx) => {
				const pivot = selectedPivot(ctx)?.pivot;
				return !!pivot && supportsPivotCondition(pivot) && !pivotConnection(ctx);
			},
			unavailable:
				'Label and value filters require an ungrouped PivotTable without report filters, hidden items, slicers or calculated fields.',
			run: async (ctx) => (await import('../dialogs/pivot-context')).openPivotCondition(ctx),
		}),
		pivotEdit({
			id: 'pivot.connections',
			label: 'Filter Connections',
			icon: icon('filter'),
			enabled: (ctx) => {
				const selected = selectedPivot(ctx);
				if (!selected || selected.pivot.slicerCacheId === undefined) return false;
				const { t, pivot } = selected;
				return pivotFilterConnections(t.workbook, t.sheet, pivot.name).length > 0;
			},
			unavailable: 'This PivotTable has no connected slicers or timelines.',
			run: async (ctx) => (await import('../dialogs/pivot-context')).openPivotConnections(ctx),
		}),
		...(
			[
				['drill-down', 'Drill Down'],
				['drill-up', 'Drill Up'],
			] as const
		).map(([id, label]) => ({
			id: `pivot.${id}`,
			label,
			icon: icon('table'),
			enabled: () => false,
			unavailable: 'This command requires a PivotTable model the editor does not support.',
			run: () => {},
		})),
		pivotEdit({
			id: 'pivot.calculated-field',
			label: 'Calculated Field',
			enabled: (ctx) => {
				const pivot = selectedPivot(ctx)?.pivot;
				return (
					!!pivot &&
					supportsPivotFormulaField(pivot) &&
					(pivot.additionalValues?.length ?? 0) + Number(!!pivot.calculatedField) < 15
				);
			},
			unavailable:
				'Calculated fields need a PivotTable without custom subtotals, with space for another value field.',
			run: async (ctx) => (await import('../dialogs/pivot-context')).openCalculatedField(ctx),
		}),
		pivotEdit({
			id: 'pivot.calculated-item',
			label: 'Calculated Item',
			enabled: (ctx) => {
				const pivot = selectedPivot(ctx)?.pivot;
				if (!pivot) return false;
				const eligible = new Set(calculatedItemFields(pivot));
				return (
					!!pivot.calculatedItems?.length ||
					[...pivotRowFields(pivot), ...pivotColumnFields(pivot)].some((field) =>
						eligible.has(field),
					)
				);
			},
			unavailable: 'Choose an ungrouped source field for calculated items.',
			run: async (ctx) =>
				(await import('../dialogs/pivot-calculated-item')).openCalculatedItem(ctx),
		}),
	];
}
