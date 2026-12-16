import type { ChartSeriesView } from './chart-view';

/** Slice offsets as fractions of the radius. A point can override its series with zero. */
export function pieSliceExplosions(series: ChartSeriesView) {
	let maximum = 0;
	const fractions = series.values.map((value, index) => {
		if (value === null || value <= 0) return 0;
		const percent = series.pointExplosions?.[index] ?? series.explosion ?? 0;
		const fraction = Number.isFinite(percent) ? Math.max(0, Math.min(400, percent)) / 100 : 0;
		maximum = Math.max(maximum, fraction);
		return fraction;
	});
	return { fractions, maximum };
}
