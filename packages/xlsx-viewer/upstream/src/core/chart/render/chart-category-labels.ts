import { excelSerialToDate } from '../date-axis';
import { renderExcelDateFormat } from '../date-format';
import { formatChartNumber } from '../number-format';
import type { ChartSummary, ChartSummarySeries } from './summary';
import { toText, type ChartRefValue } from './chart-view-series';

/**
 * Labels a text-category axis. A numeric category takes the axis's own number format when it is
 * not linked to the source (`c:numFmt sourceLinked="0"`), so month serials under `mmm` read "Jan",
 * "Feb", as Excel draws them, instead of the raw serials. Without such a format, or for text
 * categories, the cached text is used as before.
 */
export function categoryLabeller(
	chart: Pick<ChartSummary<ChartSummarySeries>, 'axes' | 'date1904'>,
): (value: ChartRefValue) => string {
	const axis = chart.axes?.find((a) => a.kind === 'cat');
	const code = axis?.numberFormat?.sourceLinked ? undefined : axis?.numberFormat?.formatCode;
	if (!code) return toText;
	return (value) => {
		if (typeof value !== 'number' || !Number.isFinite(value)) return toText(value);
		const number = formatChartNumber(value, code);
		if (number !== undefined) return number;
		// Date codes are beyond the number subset; letters inside quotes are literal text.
		if (!/[ymdhs]/iu.test(code.replace(/"[^"]*"/gu, ''))) return toText(value);
		return renderExcelDateFormat(excelSerialToDate(value, chart.date1904), code) || toText(value);
	};
}
