// When a chart part may be rewritten from its edited model. `writeChartSpace` plus
// `withUnmodelledChartChildren` is lossless only when everything the parser reported is one of the
// top-level children that are carried over; a part with anything else unmodelled (inside the plot
// area, a series or an axis) or with a value the parser could not read would lose it. Such a part
// keeps its source bytes: only reference moves (rows inserted, a sheet renamed) are patched into it,
// formula by formula, the way the DOM patch path always did; any other edit must be refused by the
// caller.
import { buildXml, parseXml, type XmlElement } from '../xml/index';
import type { ChartSpace, ChartSpaceParseResult } from './model';
import { parseChartSpace } from './parse-space';
import { writeChartSpace, type WriteChartSpaceOptions } from './write-space';
import { withUnmodelledChartChildren } from './keep-unmodelled';
import { chartReferences } from './references';
import { chartIssuesLostOnWrite } from './lost-on-write';

export { chartIssuesLostOnWrite };

/** A model as the file states it: how much of a cache a view shows depends on the loader. */
const stable = (value: unknown): unknown =>
	Array.isArray(value)
		? value.map(stable)
		: value && typeof value === 'object'
			? Object.fromEntries(
					Object.keys(value)
						.filter((key) => key !== 'viewLength')
						.sort()
						.map((key) => [key, stable((value as Record<string, unknown>)[key])]),
				)
			: value;
/** Whether two chart models say the same about the file. */
export const sameChartModel = (a: unknown, b: unknown) =>
	JSON.stringify(stable(a)) === JSON.stringify(stable(b));

/**
 * `source` with the chart formulas of `current` written into its `c:f` elements, when `current`
 * differs from `loaded` (the model of `source`) in those formulas only; `undefined` otherwise (or
 * when nothing changed).
 */
export function patchChartFormulas(
	source: string,
	loaded: ChartSpace,
	current: ChartSpace,
): string | undefined {
	const restored = structuredClone(current);
	const refs = chartReferences(restored);
	const doc = parseXml(source, { label: 'Chart part' });
	const before = chartReferences(loaded, doc.documentElement);
	if (refs.length !== before.length) return undefined;
	let changed = false;
	for (const [i, { source: prior, node }] of before.entries()) {
		const next = refs[i]!.source;
		if (next.formula === prior.formula) continue;
		// An unmatched move must not leave a part with only some of its references moved.
		if (!node) return undefined;
		node.textContent = next.formula!;
		next.formula = prior.formula!;
		changed = true;
	}
	if (!changed || !sameChartModel(restored, loaded)) return undefined;
	const declaration = /^<\?xml[^>]*\?>(\r\n|\n)?/.exec(source)?.[0] ?? '';
	return declaration + buildXml(doc.documentElement);
}

export interface ChartXmlSource {
	text: string;
	root: XmlElement;
	hadWarnings: boolean;
}

export function readChartXmlSource(text: string): ChartXmlSource {
	let hadWarnings = false;
	const root = parseXml(text, {
		label: 'Chart part',
		onWarning: () => {
			hadWarnings = true;
		},
	}).documentElement;
	return { text, root, hadWarnings };
}

export interface ChartSpaceSource extends ChartXmlSource, ChartSpaceParseResult {}

export function readChartSpaceSource(text: string): ChartSpaceSource {
	const source = readChartXmlSource(text);
	return { ...source, ...parseChartSpace(source.root) };
}

/**
 * Writes an edited source-backed chart only when the parser can preserve every reported
 * element. Unchanged models return the original XML, including its lexical formatting.
 * Carried top-level children are restored at their schema positions.
 */
export function writeChartSpaceOverSource(
	source: string,
	space: ChartSpace,
	options?: WriteChartSpaceOptions,
): string {
	return writeParsedChartSpace(readChartSpaceSource(source), space, options);
}

/** Write using the source already read by the edit planner. */
export function writeParsedChartSpace(
	parsed: ChartSpaceSource,
	space: ChartSpace,
	options?: WriteChartSpaceOptions,
): string {
	if (sameChartModel(parsed.chartSpace, space)) return parsed.text;
	if (chartIssuesLostOnWrite(parsed.issues).length)
		throw new Error('This chart has content that cannot be preserved through an edit.');
	return withUnmodelledChartChildren(
		parsed.text,
		writeChartSpace(space, options),
		space.protection === null,
		!!parsed.chartSpace.pivotSource && !space.pivotSource,
		parsed.root,
	);
}
