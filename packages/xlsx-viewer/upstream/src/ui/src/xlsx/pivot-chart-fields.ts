import type { PivotChartButton } from 'ooxml-core/xlsx';

/** The Field Buttons menu and the buttons over the plot use the same role labels. */
export const PIVOT_CHART_FIELDS = [
	{ role: 'filter', label: 'Report filter', command: 'chart.pivot-field-buttons-filter' },
	{ role: 'axis', label: 'Axis field', command: 'chart.pivot-field-buttons-axis' },
	{ role: 'legend', label: 'Legend field', command: 'chart.pivot-field-buttons-legend' },
	{ role: 'value', label: 'Value field', command: 'chart.pivot-field-buttons-value' },
] as const satisfies readonly { role: PivotChartButton; label: string; command: string }[];
