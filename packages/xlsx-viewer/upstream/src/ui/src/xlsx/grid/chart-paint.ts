// The chart painter the grid draws with, a module of its own so `chart-painter.ts` can load it on
// demand: a workbook without a chart never downloads it.
export {
	chartAccessibleName,
	chartDataDescription,
	chartView,
	renderChartSvg,
} from 'ooxml-core/xlsx';
