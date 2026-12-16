// Inserting and editing charts and pictures. A chart is edited over its neutral model
// (`ChartObject.chartSpace`, docs/shared/agnostic-core-plan.md chart step C2): `editChart` applies a
// `chart/edit` intent, `updateChart` maps a summary patch onto the same operations
// (`chart-space-patch.ts`), and the summary the painter reads is derived from the edited model.
import type { ChartObject, Workbook } from '../model';
import { type EditContext, sheetAt, sheetDrawingAt } from './context';

export { IMAGE_EXTENSIONS, addImage, newMediaPart } from './images';
import { assertBarClusterOptions } from '../../chart/bar-cluster-geometry';
import { applyChartEditIntent, type ChartEditIntent } from '../../chart/edit/intent';
import { parseChartSpace } from '../../chart/parse-space';
import type { ChartSpace } from '../../chart/model';
import { chartWithElementFills, type ChartElementFills } from './chart-element-fill';
import { chartSpaceWithPatch } from './chart-space-patch';
import { chartObjectFromSpace } from '../read/chart';
import { newChartSpaceOf } from '../write/chart';

/** What `updateChart` may change (the chart keeps its kind, source part and model). */
export type ChartPatch = Partial<
	Omit<
		ChartObject,
		| 'kind'
		| 'partName'
		| 'sourceXml'
		| 'localMacro'
		| 'styleDefinition'
		| 'formatting'
		| 'chartSpace'
		| 'editBlocked'
	>
> & { elementFills?: ChartElementFills };

/**
 * The model a chart is edited over: its own, else its kept part parsed, else the part a new chart
 * is written as.
 */
export function chartSpaceOf(workbook: Workbook, chart: ChartObject): ChartSpace {
	if (chart.chartSpace) return chart.chartSpace;
	const bytes = chart.partName ? workbook.source?.parts.get(chart.partName) : undefined;
	if (bytes) return parseChartSpace(new TextDecoder().decode(bytes)).chartSpace;
	return newChartSpaceOf(chart);
}

/**
 * Adds a chart (a new chart part is written on save); returns its index. A chart that carries a
 * `chartSpace` (a copy of another chart) keeps it; otherwise the part is built from the summary.
 */
export function addChart(ctx: EditContext, s: number, chart: Omit<ChartObject, 'kind'>): number {
	assertBarClusterOptions(chart);
	const sheet = sheetAt(ctx.workbook, s);
	const base: ChartObject = { ...structuredClone(chart), kind: 'chart' };
	delete base.partName;
	// A new chart must not inherit the original frame's identity or local actions.
	delete base.sourceXml;
	delete base.localMacro;
	const added = chartObjectFromSpace(base.chartSpace ?? newChartSpaceOf(base), base);
	return ctx.run(
		'Insert chart',
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['drawings'] }],
		() => {
			sheet.drawings.push(structuredClone(added));
			return sheet.drawings.length - 1;
		},
		{ sheet: s },
	);
}

/** Replaces the chart at `index` with `next` as one undoable step. */
function replaceChart(
	ctx: EditContext,
	s: number,
	index: number,
	label: string,
	next: ChartObject,
) {
	chartAt(ctx, s, index);
	ctx.run(
		label,
		'annotations',
		[{ kind: 'parts', sheet: s, parts: ['drawings'] }],
		() => {
			const live = chartAt(ctx, s, index);
			// A duplicated chart is written from the part it was copied from; an
			// edit of it keeps that link, as an edit of a loaded chart keeps its `partName`.
			const copiedFrom = live.partName === undefined ? live.copiedFrom : undefined;
			for (const key of Object.keys(live)) Reflect.deleteProperty(live, key);
			Object.assign(live, structuredClone(next));
			if (copiedFrom !== undefined && live.partName === undefined) live.copiedFrom = copiedFrom;
		},
		{ sheet: s },
	);
}

function chartAt(ctx: EditContext, s: number, index: number): ChartObject {
	const chart = sheetDrawingAt(ctx.workbook, s, index);
	if (!chart || chart.kind !== 'chart') throw new RangeError(`No chart at index ${index}`);
	return chart;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The summary `patch` describes, merged over `chart` as `updateChart` always has. */
function patchedSummary(chart: ChartObject, patch: ChartPatch): ChartObject {
	const after = structuredClone(chart);
	const changes = structuredClone(patch);
	delete changes.elementFills;
	// A legacy color edit replaces the parsed DrawingML choice unless the caller edits both.
	changes.series?.forEach((series, i) => {
		const before = after.series[i];
		if (!before) return;
		const legacyChanged = !same(before.color, series.color);
		const drawingChanged = !same(before.drawingColor, series.drawingColor);
		if (legacyChanged && !drawingChanged) delete series.drawingColor;
		if ((legacyChanged || drawingChanged) && same(before.fill, series.fill)) delete series.fill;
		for (const key of new Set([
			...Object.keys(before.pointColors ?? {}),
			...Object.keys(series.pointColors ?? {}),
		])) {
			const point = Number(key);
			if (
				!same(before.pointColors?.[point], series.pointColors?.[point]) &&
				same(before.pointFills?.[point], series.pointFills?.[point])
			)
				delete series.pointFills?.[point];
		}
	});
	for (const [key, value] of Object.entries(changes)) {
		if (
			[
				'kind',
				'partName',
				'sourceXml',
				'localMacro',
				'chartSpace',
				'editBlocked',
				'__proto__',
				'constructor',
				'prototype',
			].includes(key)
		)
			continue;
		if (value === undefined) Reflect.deleteProperty(after, key);
		else Reflect.set(after, key, value);
	}
	return after;
}

/**
 * Edits a chart through its summary fields. The change is applied to the chart's model with the
 * `chart/edit` operations (`chart-space-patch.ts`), so a part read from a file keeps everything the
 * patch does not name; on save an edited model is written with `chart/writeChartSpace` and an
 * unedited one keeps its part byte for byte.
 */
export function updateChart(ctx: EditContext, s: number, index: number, patch: ChartPatch): void {
	assertBarClusterOptions(patch);
	const chart = chartAt(ctx, s, index);
	if (patch.elementFills) chartWithElementFills(chart, patch.elementFills);
	const space = chartSpaceOf(ctx.workbook, chart);
	// The summary the model shows; the live summary with the patch is what it should show, so a
	// change made to the summary fields directly is applied with the patch.
	const before = chartObjectFromSpace(space, chart);
	const after = patchedSummary(chart, patch);
	const next = chartSpaceWithPatch(space, before, after, {
		...(patch.quickLayout === undefined ? {} : { layout: patch.quickLayout }),
		...(patch.elementFills ? { fills: patch.elementFills } : {}),
	});
	if (chart.editBlocked && !same(next, space)) throw new RangeError(chart.editBlocked);
	replaceChart(ctx, s, index, 'Edit chart', chartObjectFromSpace(next, after));
}

/**
 * Applies a `chart/edit` intent (what a Format pane sends) to a chart's model. A Change Colors
 * intent also records the new palette, which the colour style part is written from.
 */
export function editChart(
	ctx: EditContext,
	s: number,
	index: number,
	intent: ChartEditIntent,
): void {
	const chart = chartAt(ctx, s, index);
	const space = chartSpaceOf(ctx.workbook, chart);
	const next = applyChartEditIntent(space, intent);
	if (same(next, space)) return;
	if (chart.editBlocked) throw new RangeError(chart.editBlocked);
	const frame = intent.op === 'colorPalette' ? { ...chart, colorPalette: intent.to } : chart;
	replaceChart(ctx, s, index, 'Format chart', chartObjectFromSpace(next, frame));
}
