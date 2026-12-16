import { escapeXmlAttr } from '../opc/signature/xml-utils';

/** One tile of a preset pattern: its size plus the primitives that fill it. */
export interface PatternTile {
	/** Tile width in px. */
	w: number;
	/** Tile height in px. */
	h: number;
	/** SVG primitives that paint the tile, with no wrapping element. */
	inner: string;
}

/**
 * Builds one tile of an OOXML preset pattern (ST_PresetPatternVal), painting a
 * foreground (`fg`) on a background (`bg`). Returns `null` for unknown presets.
 *
 * The tile can wrap in a standalone SVG or an SVG pattern paint server.
 *
 * Reference: ECMA-376 Part 1, §20.1.10.33.
 */
export function getPatternTile(
	preset: string,
	foreground: string,
	background: string,
): PatternTile | null {
	const fg = escapeXmlAttr(foreground);
	const bg = escapeXmlAttr(background);
	const s = 8;
	const svg = (w: number, h: number, inner: string): PatternTile => ({ w, h, inner });
	const rect = (x: number, y: number, w: number, h: number, fill: string) =>
		`<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"/>`;
	const bgRect = (w: number, h: number) => rect(0, 0, w, h, bg);
	const line = (
		x1: number,
		y1: number,
		x2: number,
		y2: number,
		stroke: string,
		sw: number,
		extra = '',
	) =>
		`<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${stroke}" stroke-width="${sw}"${extra}/>`;
	const circle = (cx: number, cy: number, r: number, fill: string) =>
		`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`;
	// PowerPoint paints the dark and wide diagonal presets on an eight-pixel grid (#672).
	const downStripe = (step: number, width: number, phase: number) => {
		let inner = bgRect(s, s);
		for (let y = 0; y < s; y++) {
			const offset = (((y + phase) % step) + step) % step;
			for (let x = offset - step; x < s; x += step) {
				const left = Math.max(0, x);
				const right = Math.min(s, x + width);
				if (right > left) inner += rect(left, y, right - left, 1, fg);
			}
		}
		return svg(s, s, inner);
	};

	switch (preset) {
		// ── Percentage fills ──────────────────────────────────────────────
		case 'pct5':
			return svg(s, s, bgRect(s, s) + rect(0, 0, 1, 1, fg));
		case 'pct10':
			return svg(s, s, bgRect(s, s) + rect(0, 0, 1, 1, fg) + rect(4, 4, 1, 1, fg));
		case 'pct20':
			return svg(4, 4, bgRect(4, 4) + rect(0, 0, 1, 1, fg) + rect(2, 2, 1, 1, fg));
		case 'pct25':
			return svg(
				4,
				4,
				bgRect(4, 4) +
					rect(0, 0, 1, 1, fg) +
					rect(2, 0, 1, 1, fg) +
					rect(1, 2, 1, 1, fg) +
					rect(3, 2, 1, 1, fg),
			);
		case 'pct30':
			return svg(
				4,
				4,
				bgRect(4, 4) +
					rect(0, 0, 1, 1, fg) +
					rect(2, 0, 1, 1, fg) +
					rect(1, 1, 1, 1, fg) +
					rect(3, 1, 1, 1, fg) +
					rect(0, 2, 1, 1, fg) +
					rect(2, 2, 1, 1, fg),
			);
		case 'pct40':
			return svg(
				4,
				4,
				bgRect(4, 4) +
					rect(0, 0, 2, 1, fg) +
					rect(1, 1, 1, 1, fg) +
					rect(3, 1, 1, 1, fg) +
					rect(0, 2, 2, 1, fg) +
					rect(1, 3, 1, 1, fg) +
					rect(3, 3, 1, 1, fg),
			);
		case 'pct50':
			return svg(2, 2, bgRect(2, 2) + rect(0, 0, 1, 1, fg) + rect(1, 1, 1, 1, fg));
		case 'pct60':
			return svg(4, 4, rect(0, 0, 4, 4, fg) + rect(0, 0, 2, 1, bg) + rect(1, 2, 2, 1, bg));
		case 'pct70':
			return svg(
				4,
				4,
				rect(0, 0, 4, 4, fg) +
					rect(0, 0, 1, 1, bg) +
					rect(2, 0, 1, 1, bg) +
					rect(1, 2, 1, 1, bg) +
					rect(3, 2, 1, 1, bg),
			);
		case 'pct75':
			return svg(4, 4, rect(0, 0, 4, 4, fg) + rect(0, 0, 1, 1, bg) + rect(2, 2, 1, 1, bg));
		case 'pct80':
			return svg(4, 4, rect(0, 0, 4, 4, fg) + rect(0, 0, 1, 1, bg));
		case 'pct90':
			return svg(s, s, rect(0, 0, s, s, fg) + rect(0, 0, 1, 1, bg));

		// ── Horizontal lines ─────────────────────────────────────────────
		case 'horz':
			return svg(s, s, bgRect(s, s) + rect(0, 3, s, 2, fg));
		case 'ltHorz':
			return svg(s, s, bgRect(s, s) + rect(0, 0, s, 1, fg));
		case 'dkHorz':
			return svg(s, s, bgRect(s, s) + rect(0, 0, s, 4, fg));
		case 'narHorz':
			return svg(s, 4, bgRect(s, 4) + rect(0, 0, s, 1, fg) + rect(0, 2, s, 1, fg));
		case 'wdHorz':
			return svg(s, 12, bgRect(s, 12) + rect(0, 0, s, 2, fg));

		// ── Vertical lines ───────────────────────────────────────────────
		case 'vert':
			return svg(s, s, bgRect(s, s) + rect(3, 0, 2, s, fg));
		case 'ltVert':
			return svg(s, s, bgRect(s, s) + rect(0, 0, 1, s, fg));
		case 'dkVert':
			return svg(s, s, bgRect(s, s) + rect(0, 0, 4, s, fg));
		case 'narVert':
			return svg(4, s, bgRect(4, s) + rect(0, 0, 1, s, fg) + rect(2, 0, 1, s, fg));
		case 'wdVert':
			return svg(12, s, bgRect(12, s) + rect(0, 0, 2, s, fg));

		// ── Dash lines ───────────────────────────────────────────────────
		case 'dashHorz':
			return svg(s, 4, bgRect(s, 4) + rect(0, 0, 4, 1, fg));
		case 'dashVert':
			return svg(4, s, bgRect(4, s) + rect(0, 0, 1, 4, fg));

		// ── Cross / grid ─────────────────────────────────────────────────
		case 'cross':
			return svg(s, s, bgRect(s, s) + rect(3, 0, 2, s, fg) + rect(0, 3, s, 2, fg));

		// ── Diagonal lines (down) ────────────────────────────────────────
		case 'dnDiag':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, 0, s, s, fg, 2) +
					line(-s, 0, 0, s, fg, 2) +
					line(s, 0, s * 2, s, fg, 2),
			);
		case 'ltDnDiag':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, 0, s, s, fg, 1) +
					line(-s, 0, 0, s, fg, 1) +
					line(s, 0, s * 2, s, fg, 1),
			);
		case 'dkDnDiag':
			return downStripe(4, 2, 0);
		case 'wdDnDiag':
			return downStripe(8, 3, -1);
		case 'dashDnDiag':
			return svg(s, s, bgRect(s, s) + line(0, 0, s, s, fg, 1, ' stroke-dasharray="4,4"'));

		// ── Diagonal lines (up) ──────────────────────────────────────────
		case 'upDiag':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, s, s, 0, fg, 2) +
					line(-s, s, 0, 0, fg, 2) +
					line(s, s, s * 2, 0, fg, 2),
			);
		case 'ltUpDiag':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, s, s, 0, fg, 1) +
					line(-s, s, 0, 0, fg, 1) +
					line(s, s, s * 2, 0, fg, 1),
			);
		case 'dkUpDiag':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, s, s, 0, fg, 3) +
					line(-s, s, 0, 0, fg, 3) +
					line(s, s, s * 2, 0, fg, 3),
			);
		case 'wdUpDiag':
			return svg(
				12,
				12,
				bgRect(12, 12) +
					line(0, 12, 12, 0, fg, 4) +
					line(-12, 12, 0, 0, fg, 4) +
					line(12, 12, 24, 0, fg, 4),
			);
		case 'dashUpDiag':
			return svg(s, s, bgRect(s, s) + line(0, s, s, 0, fg, 1, ' stroke-dasharray="4,4"'));

		// ── Diagonal cross ───────────────────────────────────────────────
		case 'diagCross':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, 0, s, s, fg, 1) +
					line(-s, 0, 0, s, fg, 1) +
					line(s, 0, s * 2, s, fg, 1) +
					line(0, s, s, 0, fg, 1) +
					line(-s, s, 0, 0, fg, 1) +
					line(s, s, s * 2, 0, fg, 1),
			);

		// ── Checkerboard ─────────────────────────────────────────────────
		case 'smCheck':
			return svg(4, 4, bgRect(4, 4) + rect(0, 0, 2, 2, fg) + rect(2, 2, 2, 2, fg));
		case 'lgCheck':
			return svg(s, s, bgRect(s, s) + rect(0, 0, 4, 4, fg) + rect(4, 4, 4, 4, fg));

		// ── Grids ────────────────────────────────────────────────────────
		case 'smGrid':
			return svg(s, s, bgRect(s, s) + rect(0, 0, s, 1, fg) + rect(0, 0, 1, s, fg));
		case 'lgGrid':
			return svg(16, 16, bgRect(16, 16) + rect(0, 0, 16, 1, fg) + rect(0, 0, 1, 16, fg));
		case 'dotGrid':
			return svg(
				s,
				s,
				bgRect(s, s) +
					circle(0, 0, 0.5, fg) +
					circle(4, 0, 0.5, fg) +
					circle(0, 4, 0.5, fg) +
					circle(4, 4, 0.5, fg) +
					rect(0, 0, s, 0.5, fg) +
					rect(0, 0, 0.5, s, fg),
			);

		// ── Confetti ─────────────────────────────────────────────────────
		case 'smConfetti':
			return svg(
				s,
				s,
				bgRect(s, s) +
					rect(1, 0, 1, 1, fg) +
					rect(5, 1, 1, 1, fg) +
					rect(3, 3, 1, 1, fg) +
					rect(7, 2, 1, 1, fg) +
					rect(0, 5, 1, 1, fg) +
					rect(4, 6, 1, 1, fg) +
					rect(2, 7, 1, 1, fg) +
					rect(6, 5, 1, 1, fg),
			);
		case 'lgConfetti':
			return svg(
				s,
				s,
				bgRect(s, s) +
					rect(0, 0, 2, 2, fg) +
					rect(5, 1, 2, 2, fg) +
					rect(2, 4, 2, 2, fg) +
					rect(6, 5, 2, 2, fg),
			);

		// ── Brick ────────────────────────────────────────────────────────
		case 'horzBrick':
			return svg(
				s,
				s,
				bgRect(s, s) +
					rect(0, 0, s, 1, fg) +
					rect(0, 0, 1, 4, fg) +
					rect(0, 4, s, 1, fg) +
					rect(4, 4, 1, 4, fg),
			);
		case 'diagBrick':
			return svg(
				s,
				s,
				bgRect(s, s) + line(0, 4, 4, 0, fg, 1) + line(4, s, s, 4, fg, 1) + line(0, s, s, 0, fg, 1),
			);

		// ── Diamond ──────────────────────────────────────────────────────
		case 'solidDmnd':
			return svg(s, s, `${bgRect(s, s)}<polygon points="4,0 8,4 4,8 0,4" fill="${fg}"/>`);
		case 'openDmnd':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(4, 0, s, 4, fg, 1) +
					line(s, 4, 4, s, fg, 1) +
					line(4, s, 0, 4, fg, 1) +
					line(0, 4, 4, 0, fg, 1),
			);
		case 'dotDmnd':
			return svg(
				s,
				s,
				bgRect(s, s) +
					circle(4, 0, 0.75, fg) +
					circle(s, 4, 0.75, fg) +
					circle(4, s, 0.75, fg) +
					circle(0, 4, 0.75, fg) +
					circle(4, 4, 0.75, fg),
			);

		// ── Plaid ────────────────────────────────────────────────────────
		case 'plaid':
			return svg(
				s,
				s,
				bgRect(s, s) +
					rect(0, 0, 4, 4, fg) +
					rect(0, 0, s, 1, fg) +
					rect(0, 2, s, 1, fg) +
					rect(0, 0, 1, s, fg) +
					rect(2, 0, 1, s, fg),
			);

		// ── Sphere ───────────────────────────────────────────────────────
		case 'sphere': {
			const defs = `<defs><radialGradient id="sph" cx="35%" cy="35%" r="60%"><stop offset="0%" stop-color="${bg}" stop-opacity="0.8"/><stop offset="100%" stop-color="${fg}" stop-opacity="1"/></radialGradient></defs>`;
			return svg(s, s, `${bgRect(s, s)}${defs}<circle cx="4" cy="4" r="3.5" fill="url(#sph)"/>`);
		}

		// ── Weave ────────────────────────────────────────────────────────
		case 'weave':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(0, 0, 4, 4, fg, 1.5) +
					line(4, 4, 0, s, fg, 1.5) +
					line(s, 0, 4, 4, fg, 1.5) +
					line(4, 4, s, s, fg, 1.5) +
					line(4, 0, s, 4, fg, 1.5) +
					line(0, 4, 4, s, fg, 1.5),
			);

		// ── Divot ────────────────────────────────────────────────────────
		case 'divot':
			return svg(
				s,
				s,
				bgRect(s, s) +
					line(2, 1, 2, 3, fg, 1) +
					line(1, 2, 3, 2, fg, 1) +
					line(6, 5, 6, 7, fg, 1) +
					line(5, 6, 7, 6, fg, 1),
			);

		// ── Shingle ──────────────────────────────────────────────────────
		case 'shingle':
			return svg(
				s,
				s,
				bgRect(s, s) + line(0, 0, s, s, fg, 1) + line(0, s, 4, 4, fg, 1) + rect(0, 7, s, 1, fg),
			);

		// ── Wave ─────────────────────────────────────────────────────────
		case 'wave':
			return svg(
				s,
				s,
				`${bgRect(s, s)}<path d="M0,2 Q2,0 4,2 Q6,4 8,2" stroke="${fg}" stroke-width="1" fill="none"/><path d="M0,6 Q2,4 4,6 Q6,8 8,6" stroke="${fg}" stroke-width="1" fill="none"/>`,
			);

		// ── Trellis ──────────────────────────────────────────────────────
		case 'trellis':
			return svg(
				4,
				4,
				bgRect(4, 4) +
					rect(0, 0, 4, 1, fg) +
					rect(0, 2, 4, 1, fg) +
					rect(0, 0, 1, 4, fg) +
					rect(2, 0, 1, 4, fg),
			);

		// ── ZigZag ───────────────────────────────────────────────────────
		case 'zigZag':
			return svg(
				s,
				s,
				`${bgRect(s, s)}<path d="M0,4 L2,0 L4,4 L6,0 L8,4" stroke="${fg}" stroke-width="1" fill="none"/><path d="M0,8 L2,4 L4,8 L6,4 L8,8" stroke="${fg}" stroke-width="1" fill="none"/>`,
			);

		default:
			return null;
	}
}
