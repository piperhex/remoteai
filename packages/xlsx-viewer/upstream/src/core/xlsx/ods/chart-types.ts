import type { ChartType } from '../model';

export const chartClasses = new Map<ChartType, string>([
	['column', 'bar'],
	['bar', 'bar'],
	['line', 'line'],
	['area', 'area'],
	['pie', 'circle'],
	['doughnut', 'ring'],
	['scatter', 'scatter'],
	['radar', 'radar'],
]);
export const legendPositions = { r: 'end', l: 'start', t: 'top', b: 'bottom', tr: 'top-end' };
