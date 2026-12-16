// Whether a chart part may be rewritten from its edited model, kept apart from the writer in
// `keep-source.ts` so a check of a selected chart does not load the chart parser and writer.
import type { ChartParseIssue } from './model-series';
import { CHART_POINTS_LIMITED } from './point-limit';

/** The unmodelled elements `withUnmodelledChartChildren` carries into an edited part. */
const CARRIED = new Set(['c:chartSpace/c:pivotSource', 'c:chartSpace/c:protection']);

/** The issues an edited part would lose; empty when the part can be written from its model. */
export function chartIssuesLostOnWrite(issues: readonly ChartParseIssue[]): ChartParseIssue[] {
	return issues.filter(
		(issue) =>
			issue.code !== CHART_POINTS_LIMITED &&
			(issue.code !== 'CHART_ELEMENT_NOT_MODELLED' ||
				issue.element === undefined ||
				!CARRIED.has(issue.element)),
	);
}
