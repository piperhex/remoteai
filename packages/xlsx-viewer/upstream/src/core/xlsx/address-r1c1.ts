import { MAX_COL, MAX_ROW, normalizeRange, type CellAddress, type CellRange } from './address';

import type { RefCorner, RefSpec } from './formula/ast';

const axisText = (axis: 'R' | 'C', at: number, base: number, absolute: boolean): string => {
	if (absolute) return axis + (at + 1);
	return at === base ? axis : `${axis}[${at - base}]`;
};

/** Formats a reference relative to the cell that owns the formula. */
export function formatR1C1Ref(spec: RefSpec, base: CellAddress): string {
	const cornerText = (corner: RefCorner) =>
		(spec.kind === 'cols' ? '' : axisText('R', corner.row, base.row, corner.rowAbs)) +
		(spec.kind === 'rows' ? '' : axisText('C', corner.col, base.col, corner.colAbs));
	const start = cornerText(spec.start);
	if (spec.kind === 'cell') return start;
	const end = cornerText(spec.end);
	if ((spec.kind === 'cols' || spec.kind === 'rows') && start === end) return start;
	return `${start}:${end}`;
}

const R1C1_CORNER = /(?:R(\[[+-]?\d+\]|\d+)?(?:C(\[[+-]?\d+\]|\d+)?)?|C(\[[+-]?\d+\]|\d+)?)/iy;

const dimension = (text: string | undefined, base: number, size: number): number | undefined => {
	if (!text) return base;
	if (text.startsWith('[')) {
		const offset = Number(text.slice(1, -1));
		// Excel wraps relative coordinates at sheet edges, but rejects a full-grid offset.
		if (Math.abs(offset) >= size) return undefined;
		return (((base + offset) % size) + size) % size;
	}
	const at = Number(text) - 1;
	return at >= 0 && at < size ? at : undefined;
};

function readCorner(
	source: string,
	at: number,
	base: CellAddress,
): { kind: 'cell' | 'rows' | 'cols'; corner: RefCorner; length: number } | undefined {
	R1C1_CORNER.lastIndex = at;
	const match = R1C1_CORNER.exec(source);
	if (!match) return undefined;
	const text = match[0];
	const kind = /^[Cc]/.test(text) ? 'cols' : /[Cc]/.test(text) ? 'cell' : 'rows';
	const rowText = match[1];
	const colText = match[2] ?? match[3];
	const row = kind === 'cols' ? 0 : dimension(rowText, base.row, MAX_ROW + 1);
	const col = kind === 'rows' ? 0 : dimension(colText, base.col, MAX_COL + 1);
	if (row === undefined || col === undefined) return undefined;
	return {
		kind,
		corner: {
			row,
			col,
			rowAbs: !!rowText && !rowText.startsWith('['),
			colAbs: !!colText && !colText.startsWith('['),
		},
		length: text.length,
	};
}

/** Reads an R1C1 reference and retains its absolute/relative flags for formula conversion. */
export function readR1C1Reference(
	source: string,
	at: number,
	base: CellAddress,
	boundary: (source: string, end: number) => boolean,
): { ref: RefSpec; length: number } | undefined {
	const first = readCorner(source, at, base);
	if (!first) return undefined;
	const next = at + first.length;
	const second = source[next] === ':' ? readCorner(source, next + 1, base) : undefined;
	const pair = second?.kind === first.kind && boundary(source, next + 1 + second.length);
	if (!pair && !boundary(source, next)) return undefined;
	const start = first.corner;
	const end = { ...(pair ? second.corner : start) };
	if (first.kind === 'rows') end.col = MAX_COL;
	if (first.kind === 'cols') end.row = MAX_ROW;
	return {
		ref: { kind: first.kind === 'cell' && pair ? 'area' : first.kind, start, end },
		length: pair ? first.length + 1 + second.length : first.length,
	};
}

/**
 * Parses an unqualified R1C1 cell/range or whole rows/columns relative to a zero-based base.
 * Absolute indexes are one-based. Relative indexes wrap at sheet edges, as in Excel INDIRECT.
 * Malformed references, mixed endpoint kinds and out-of-grid absolute indexes return undefined.
 */
export function parseR1C1Range(text: string, base: CellAddress): CellRange | undefined {
	if (
		!Number.isInteger(base.row) ||
		!Number.isInteger(base.col) ||
		base.row < 0 ||
		base.row > MAX_ROW ||
		base.col < 0 ||
		base.col > MAX_COL
	)
		return undefined;
	const source = text.trim();
	const match = readR1C1Reference(source, 0, base, (input, end) => end === input.length);
	if (!match) return undefined;
	const { start, end } = match.ref;
	return normalizeRange({
		start: { row: start.row, col: start.col },
		end: { row: end.row, col: end.col },
	});
}

/** An absolute cell address as shown in the Name Box. */
export const formatR1C1Address = ({ row, col }: CellAddress): string => `R${row + 1}C${col + 1}`;
