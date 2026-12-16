import { deepEqual } from '../../opc/model-equality';
import type { Border, Color, Fill } from '../model';
import { BORDER_STYLES, PATTERNS } from './style-values';
import { refuseStyle, type StylePool, view } from './write-style-pool';

/** BrtColor ([MS-XLSB] 2.4.337). Leave the RGB-valid bit off for palette
 * and theme colours so that Excel uses the workbook's own colour scheme. */
export function writeColor(record: DataView, offset: number, color: Color = {}): void {
	const { rgb, theme, indexed, auto, tint = 0 } = color;
	if (
		[rgb, theme, indexed].filter((v) => v !== undefined).length + Number(!!auto) > 1 ||
		!Number.isFinite(tint) ||
		Math.abs(tint) > 1
	)
		refuseStyle();
	record.setUint32(offset, 0);
	record.setUint32(offset + 4, 0);
	record.setInt16(offset + 2, Math.round(tint * 32767), true);
	if (rgb !== undefined) {
		if (!/^(?:[a-f0-9]{2})?[a-f0-9]{6}$/i.test(rgb)) refuseStyle();
		record.setUint8(offset, 5);
		record.setUint32(
			offset + 4,
			Number.parseInt(rgb.slice(-6) + (rgb.length === 8 ? rgb.slice(0, 2) : 'FF'), 16),
		);
	} else if (theme !== undefined || indexed !== undefined) {
		const id = theme ?? indexed!;
		if (!Number.isInteger(id) || id < 0 || id > (theme !== undefined ? 11 : 65)) refuseStyle();
		record.setUint8(offset, theme !== undefined ? 6 : 2);
		record.setUint8(offset + 1, id);
	} else if (tint) refuseStyle();
}

function fraction(value: number): number {
	if (!Number.isFinite(value) || value < 0 || value > 1) refuseStyle();
	return value;
}

/** BrtFill 2.4.681 and GradientStop 2.5.68. The 68-byte header is shared
 * by pattern and gradient records. Only a gradient has a variable tail. */
export function fillIndex(pool: StylePool, index: number, next: Fill): number {
	if (!pool.items[index]) refuseStyle();
	if (next.type === 'gradient') {
		if (next.stops.length > 256) refuseStyle();
		const bytes = new Uint8Array(68 + next.stops.length * 16);
		const record = view(bytes);
		record.setUint32(0, 40, true);
		if (next.gradient === 'path') {
			if (next.degree) refuseStyle();
			record.setUint32(20, 1, true);
			record.setFloat64(32, fraction(next.left ?? 0), true);
			record.setFloat64(40, fraction(next.right ?? 0), true);
			record.setFloat64(48, fraction(next.top ?? 0), true);
			record.setFloat64(56, 1 - fraction(next.bottom ?? 0), true);
		} else {
			if (!Number.isFinite(next.degree ?? 0) || next.left || next.right || next.top || next.bottom)
				refuseStyle();
			record.setFloat64(24, next.degree ?? 0, true);
		}
		record.setUint32(64, next.stops.length, true);
		for (const [i, stop] of next.stops.entries()) {
			writeColor(record, 68 + i * 16, stop.color);
			record.setFloat64(76 + i * 16, fraction(stop.position), true);
		}
		return pool.append(bytes, index);
	}
	const pattern = PATTERNS.indexOf(next.pattern);
	if (pattern < 0 || (!pattern && (next.fgColor || next.bgColor))) refuseStyle();
	const bytes = new Uint8Array(68);
	const record = view(bytes);
	record.setUint32(0, pattern, true);
	writeColor(record, 4, next.fgColor ?? { indexed: 64 });
	writeColor(record, 12, next.bgColor ?? { indexed: 65 });
	return pool.append(bytes, index);
}

/** BrtBorder 2.4.314. Keep even unmodelled bytes of edges the edit did not touch. */
export function borderIndex(pool: StylePool, index: number, old: Border, next: Border): number {
	const bytes = pool.template(index);
	if (bytes.length !== 51 || (!next.diagonal && (next.diagonalDown || next.diagonalUp)))
		refuseStyle();
	const record = view(bytes);
	record.setUint8(
		0,
		(record.getUint8(0) & ~3) | (next.diagonalDown ? 1 : 0) | (next.diagonalUp ? 2 : 0),
	);
	const edges = ['top', 'bottom', 'left', 'right', 'diagonal'] as const;
	for (const [i, key] of edges.entries()) {
		const edge = next[key];
		if (deepEqual(old[key], edge)) continue;
		const at = 1 + i * 10;
		const style = BORDER_STYLES.indexOf(edge?.style);
		if (style < 0 || (edge && !style)) refuseStyle();
		record.setUint8(at, style);
		if (!deepEqual(old[key]?.color, edge?.color) || !old[key] || !edge)
			writeColor(record, at + 2, edge?.color);
	}
	return pool.append(bytes, index);
}
