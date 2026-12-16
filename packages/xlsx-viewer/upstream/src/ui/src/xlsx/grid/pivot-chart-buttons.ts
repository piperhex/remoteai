import {
	pivotChartButtons,
	pivotChartTable,
	pivotAreaItems,
	pivotFieldLayout,
	type ChartObject,
	type PivotChartButton,
} from 'ooxml-core/xlsx';
import { h } from './dom';
import type { GridView } from './grid-view';
import { PIVOT_CHART_FIELDS } from '../pivot-chart-fields';

export function paintPivotChartButtons(
	view: GridView,
	node: HTMLElement,
	chart: ChartObject,
): void {
	const workbook = view.workbook();
	const bound = workbook && pivotChartTable(workbook, chart);
	if (!bound) return;
	const { pivot } = bound;
	const visible = pivotChartButtons(chart);
	if (!visible.size) return;
	const layout = pivotFieldLayout(pivot);
	const data: Record<PivotChartButton, string[]> = {
		filter: layout.filter ? [layout.filter] : [],
		axis: layout.rows,
		legend: layout.columns,
		value: pivotAreaItems(layout, pivot.calculatedField).values.map((entry) => entry.caption),
	};
	const host = h(view.doc, 'div', 'xg-pivot-chart-buttons');
	const protectedSheet = workbook.sheets[bound.sheet]?.protection;
	const disabled =
		view.ctx.readOnly() ||
		!bound.canEditFields ||
		(!!protectedSheet?.sheet && !protectedSheet.allow?.includes('objects'));
	for (const { role, label } of PIVOT_CHART_FIELDS) {
		if (!visible.has(role)) continue;
		for (const field of data[role]) {
			const name = view.ctx.t('{role}: {field}', { role: view.ctx.t(label), field });
			const button = h(view.doc, 'button', '', {
				type: 'button',
				'aria-haspopup': 'dialog',
				'aria-label': name,
				title: disabled
					? view.ctx.t('Select an editable PivotChart linked to a worksheet PivotTable.')
					: name,
			});
			button.textContent = field;
			if (disabled) button.setAttribute('aria-disabled', 'true');
			button.addEventListener('pointerdown', (event) => event.stopPropagation());
			button.addEventListener('keydown', (event) => {
				if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
			});
			button.addEventListener('click', (event) => {
				event.stopPropagation();
				if (!disabled) void view.ctx.dialogs.open('pivot-chart-field', { chart, role, field });
			});
			host.append(button);
		}
	}
	if (host.childElementCount) {
		node.setAttribute('role', 'group');
		node.append(host);
	}
}
