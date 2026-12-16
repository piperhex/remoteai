import { clusteredBarGeometry, DEFAULT_BAR_GAP_WIDTH } from '../bar-cluster-geometry';
import type { ChartViewModel } from './chart-view';
import type { ChartSummary } from './summary';

type ChartSpacing = Pick<ChartSummary, 'barGapWidth' | 'barOverlap' | 'grouping'>;

/** Effective authored spacing. Imported charts already carry OOXML's explicit defaults. */
export function chartBarSpacing(
	chart: ChartSpacing,
): Required<Pick<ChartSummary, 'barGapWidth' | 'barOverlap'>> {
	const stacked = chart.grouping === 'stacked' || chart.grouping === 'percentStacked';
	return {
		barGapWidth: chart.barGapWidth ?? DEFAULT_BAR_GAP_WIDTH,
		barOverlap: chart.barOverlap ?? (stacked ? 100 : 0),
	};
}

/** The width and series offsets shared by the bar painter and its error bars. */
export function barLayout(model: ChartViewModel, bandSize: number) {
	const count = Math.max(1, model.series.length);
	const geometry = clusteredBarGeometry(bandSize, count, chartBarSpacing(model));
	const barSize = geometry.singleBarWidth;
	const offset = (si: number): number =>
		model.horizontal
			? geometry.clusterWidth / 2 - barSize - si * geometry.step
			: -geometry.clusterWidth / 2 + si * geometry.step;
	return { barSize, offset };
}
