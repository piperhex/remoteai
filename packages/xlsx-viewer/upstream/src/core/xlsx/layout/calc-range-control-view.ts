import type { FormControlObject } from '../model';
import type { PixelBox } from './anchors';
import { controlBounds, type ControlState } from './form-control-state';

export const CALC_CONTROL_UNIT = 96 / 720;

function rect(x: number, y: number, w: number, h: number, color: string): string {
	return `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${color}"/>`;
}

function bevel(x: number, y: number, w: number, h: number, inset: number, shadow: string): string {
	const left = x + inset;
	const top = y + inset;
	const right = x + w - inset;
	const bottom = y + h - inset;
	return `<path d="M${left} ${bottom}V${top}H${right}" fill="none" stroke="${shadow}"/><path d="M${left} ${bottom}H${right}V${top}" fill="none" stroke="#FFFFFF"/>`;
}

function button(x: number, y: number, w: number, h: number, spin = false): string {
	if (w < 4 || h < 4) return rect(x, y, w, h, '#ECE9D8');
	const outside = spin ? '#000000' : '#E3E3E3';
	const inside = spin ? '#E3E3E3' : '#000000';
	return (
		bevel(x, y, w, h, 0, outside) +
		bevel(x, y, w, h, 1, inside) +
		rect(x + 2, y + 2, w - 3, h - 3, '#ECE9D8')
	);
}

function arrow(
	x: number,
	y: number,
	w: number,
	h: number,
	horizontal: boolean,
	reverse: boolean,
	enabled: boolean,
	spin: boolean,
): string {
	const half = Math.max(0, Math.floor(Math.min(w, h) / 2) - (spin ? 3 : 10));
	const depth = Math.floor(half / 2);
	const cx = x + Math.floor(w / 2);
	const cy = y + Math.floor(h / 2);
	const direction = reverse ? -1 : 1;
	const tip = direction * depth;
	const base = -direction * (half - depth);
	const path = horizontal
		? `M${cx + tip} ${cy}L${cx + base} ${cy - half}V${cy + half}Z`
		: `M${cx} ${cy + tip}L${cx - half} ${cy + base}H${cx + half}Z`;
	return `<path d="${path}" fill="${enabled ? '#FFFFFF' : '#E3E3E3'}"/>`;
}

export function calcRangeControlBody(
	control: FormControlObject,
	state: ControlState,
	{ w, h }: PixelBox,
): string {
	const width = Math.round(w / CALC_CONTROL_UNIT);
	const height = Math.round(h / CALC_CONTROL_UNIT);
	const { min, max } = controlBounds(control);
	const spin = control.controlType === 'spin';
	const horizontal = control.horizontal ?? (!spin && width >= height);
	const length = horizontal ? width : height;
	const breadth = horizontal ? height : width;
	const drawButton = (offset: number, size: number) =>
		horizontal ? button(offset, 0, size, breadth, spin) : button(0, offset, breadth, size, spin);
	const drawArrow = (offset: number, size: number, reverse: boolean, enabled: boolean) =>
		horizontal
			? arrow(offset, 0, size, breadth, true, reverse, enabled, spin)
			: arrow(0, offset, breadth, size, false, reverse, enabled, spin);
	const end = spin ? Math.round(length / 2) : Math.min(breadth, Math.floor(length / 2));
	const lastStart = spin ? end : length - end;
	const lastSize = length - lastStart;
	const range = max - min;
	// Calc imports the Excel page step as an equivalent visible fraction of the scroll range.
	const page = Math.max(0, control.page ?? 1);
	const visible =
		!spin && range > 0 && page > 0 ? Math.max(1, Math.floor((range * page) / (range + page))) : 0;
	const track = lastStart - end;
	const thumb =
		range > 0 ? Math.min(track, Math.max(6, Math.floor((track * visible) / range))) : track;
	const travel = Math.max(0, range - visible);
	const value = Math.min(travel, state.value - min);
	const start = end + (travel > 0 ? Math.floor(((track - thumb) * value) / travel) : 0);
	const trackSection = (offset: number, size: number) =>
		size > 0
			? horizontal
				? rect(offset, 0, size, breadth + 1, '#0C0C0C')
				: rect(0, offset, breadth + 1, size, '#0C0C0C')
			: '';
	const thumbEnd = start + thumb;
	const trackBody =
		track > 0
			? trackSection(end, start - end) +
				trackSection(thumbEnd, lastStart - thumbEnd + 1) +
				drawButton(start, thumb - 1)
			: '';
	const reverseEnablesIncrease = spin && !horizontal;
	const canDecrease = state.value > min;
	const canIncrease = state.value < min + travel;
	const buttons = drawButton(0, end) + drawButton(lastStart, lastSize);
	const arrows =
		drawArrow(0, end, true, reverseEnablesIncrease ? canIncrease : canDecrease) +
		drawArrow(lastStart, lastSize, false, reverseEnablesIncrease ? canDecrease : canIncrease);
	return `<g transform="scale(${CALC_CONTROL_UNIT})">${trackBody}${buttons}${arrows}</g>`;
}
