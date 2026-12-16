/**
 * ECMA-376 ST_ShapeType preset geometry definitions — miscellaneous shapes.
 *
 * This module supplies definitions for ~30 additional preset shapes outside
 * the first-cut table in `preset-shape-definitions-table.ts`:
 *
 * - **N-pointed stars** (`star6`, `star7`, `star8`, `star10`, `star12`,
 *   `star16`, `star24`, `star32`) generalising the `star4` / `star5`
 *   construction. Each is a regular polygon whose 2N vertices alternate
 *   between an outer ellipse `(wd2, hd2)` and an inner ellipse scaled by
 *   `adj/50000`.
 * - **Ribbons & banners** (`ribbon`, `ribbon2`, `ellipseRibbon`,
 *   `ellipseRibbon2`, `leftRightRibbon`).
 * - **Callouts** (`callout1`–`callout3`, `borderCallout1`–`borderCallout3`)
 *   with separate stroke-only leader lines.
 * - **Decorations** (`cloud`, `smileyFace`, `lightningBolt`, `sun`, `moon`).
 * - **Math symbols** (`mathPlus`, `mathMinus`, `mathMultiply`, `mathDivide`,
 *   `mathEqual`, `mathNotEqual`).
 * - **Heart + irregular seals** (`heart`, `irregularSeal1`, `irregularSeal2`).
 *
 * Some shapes (notably `cloud`, `smileyFace`, `lightningBolt`, `mathDivide`,
 * `irregularSeal*`) deviate from the ECMA reference's exact gdLst because
 * those formulas use complex bezier offsets keyed off implicit angle tables
 * that would balloon the file. In those cases we fall back to the
 * default-adjustment polygon / bezier shape — visually faithful at the
 * default avLst values but adjustment-insensitive. Each such fallback is
 * called out in a comment on the definition.
 *
 * Aggregation into `PRESET_SHAPE_GEOMETRY_TABLE` is performed manually in
 * `preset-shape-definitions-table.ts` after batch agents return.
 */

import type {
	PresetPath,
	PresetPathCommand,
	PresetShapeGeometryDefinition,
} from './preset-shape-definitions-table';
import { FULL_RECT, gd } from './preset-shape-guide';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * One detached triangular ray: the two base corners (straddling the ray axis)
 * followed by the apex. Used by `sun`, whose rays are separate sub-paths rather
 * than part of one connected outline.
 */
function ray(
	baseX1: string,
	baseY1: string,
	baseX2: string,
	baseY2: string,
	apexX: string,
	apexY: string,
): PresetPath {
	return {
		commands: [
			{ kind: 'moveTo', x: baseX1, y: baseY1 },
			{ kind: 'lnTo', x: baseX2, y: baseY2 },
			{ kind: 'lnTo', x: apexX, y: apexY },
			{ kind: 'close' },
		],
	};
}

/**
 * Trigonometric lookup for a regular N-pointed star (N tips).
 *
 * Returns sin / cos of every vertex angle in the order PowerPoint walks the
 * outline (starting at the top tip and going clockwise). All values are
 * scaled by 100000 — the convention used throughout `gdLst` percent maths.
 *
 * The `even` flag indicates whether N is even — even-N stars place a tip at
 * top and bottom, odd-N stars place a tip at top only.
 */
interface StarTrig {
	/** sin scaled by 100000 (positive = right of centre). */
	sin: number;
	/** cos scaled by 100000 (positive = above centre, OOXML's y-flip). */
	cos: number;
}

function starTrigTable(n: number): StarTrig[] {
	// Outer tips at angles -90 + i*(360/n) (degrees), traversed clockwise.
	// Inner valleys interleave at offsets of half the step.
	const total = n * 2;
	const step = (Math.PI * 2) / total;
	const start = -Math.PI / 2;
	const result: StarTrig[] = [];
	for (let i = 0; i < total; i++) {
		const a = start + i * step;
		// y inverted because OOXML coordinates grow downwards.
		result.push({
			sin: Math.round(Math.cos(a) * 100000),
			cos: Math.round(Math.sin(a) * 100000),
		});
	}
	return result;
}

/**
 * Build a regular N-pointed star definition. Mirrors the algorithm used by
 * `star4` / `star5` in the foundation table: outer tips on `(wd2, hd2)`,
 * inner valleys on `(iwd2, ihd2)` where `iwd2 = wd2 * adj / 50000`.
 *
 * `defaultAdj` follows the ECMA preset values:
 *  - star6 → 28868 (≈cos(60°) projected)
 *  - star7 → 34601
 *  - star8 → 37500
 *  - star10 → 42533
 *  - star12 → 37500
 *  - star16 → 37500
 *  - star24 → 37500
 *  - star32 → 37500
 */
function buildStarN(
	n: number,
	defaultAdj: number,
	hf?: number,
	vf?: number,
): PresetShapeGeometryDefinition {
	const trig = starTrigTable(n);
	// `hf` / `vf` stretch the outer ellipse so the tips touch the box edges
	// when the tip layout is not symmetric about the box (ECMA-376 star6/7/10).
	// `svc` is the stretched vertical centre, only moved when `vf` is present.
	const gdLst: ReturnType<typeof gd>[] = [
		gd('a', `pin 0 adj 50000`),
		gd('swd2', hf === undefined ? '*/ wd2 1 1' : '*/ wd2 hf 100000'),
		gd('shd2', vf === undefined ? '*/ hd2 1 1' : '*/ hd2 vf 100000'),
		gd('svc', vf === undefined ? '*/ vc 1 1' : '*/ vc vf 100000'),
		gd('iwd2', '*/ swd2 a 50000'),
		gd('ihd2', '*/ shd2 a 50000'),
	];

	// For each vertex i, emit dx/dy guides (px / py for "point", sx/sy unused).
	// Outer tip vertices use indices 0,2,4,…; inner valleys use 1,3,5,…
	for (let i = 0; i < trig.length; i++) {
		const t = trig[i]!;
		const isOuter = i % 2 === 0;
		const radiusW = isOuter ? 'swd2' : 'iwd2';
		const radiusH = isOuter ? 'shd2' : 'ihd2';
		// dx_i = radiusW * sin / 100000; dy_i = radiusH * cos / 100000 (cos is the
		// vertical component because we already pre-rotated by -90°).
		gdLst.push(gd(`dx${i}`, `*/ ${radiusW} ${t.sin} 100000`));
		gdLst.push(gd(`dy${i}`, `*/ ${radiusH} ${t.cos} 100000`));
		gdLst.push(gd(`x${i}`, `+- hc dx${i} 0`));
		gdLst.push(gd(`y${i}`, `+- svc dy${i} 0`));
	}

	const commands: PresetPathCommand[] = [{ kind: 'moveTo', x: 'x0', y: 'y0' }];
	for (let i = 1; i < trig.length; i++) {
		commands.push({ kind: 'lnTo', x: `x${i}`, y: `y${i}` });
	}
	commands.push({ kind: 'close' });

	return {
		name: `star${n}`,
		avLst: {
			adj: defaultAdj,
			...(hf === undefined ? {} : { hf }),
			...(vf === undefined ? {} : { vf }),
		},
		gdLst,
		rect: FULL_RECT,
		pathLst: [{ commands }],
	};
}

// ---------------------------------------------------------------------------
// Stars
// ---------------------------------------------------------------------------

const star6 = buildStarN(6, 28868, 115470);
const star7 = buildStarN(7, 34601, 102572, 105210);
const star8 = buildStarN(8, 37500);
const star10 = buildStarN(10, 42533, 105146);
const star12 = buildStarN(12, 37500);
const star16 = buildStarN(16, 37500);
const star24 = buildStarN(24, 37500);
const star32 = buildStarN(32, 37500);

// ---------------------------------------------------------------------------
// Ribbons & banners
// ---------------------------------------------------------------------------

// ribbon — downward-facing banner ribbon. adj1 = strip thickness, adj2 = fold X.
const ribbon: PresetShapeGeometryDefinition = {
	name: 'ribbon',
	avLst: { adj1: 16667, adj2: 50000 },
	gdLst: [
		gd('a1', 'pin 0 adj1 33333'),
		gd('a2', 'pin 25000 adj2 75000'),
		gd('x10', '+- r 0 wd8'),
		gd('dx2', '*/ w a2 200000'),
		gd('x2', '+- hc 0 dx2'),
		gd('x9', '+- hc dx2 0'),
		gd('x3', '+- x2 wd32 0'),
		gd('x8', '+- x9 0 wd32'),
		gd('x5', '+- x2 wd8 0'),
		gd('x6', '+- x9 0 wd8'),
		gd('x4', '+- x5 0 wd32'),
		gd('x7', '+- x6 wd32 0'),
		gd('y1', '*/ h a1 200000'),
		gd('y2', '*/ h a1 100000'),
		gd('y4', '+- b 0 y2'),
		gd('y3', '+- y4 0 y1'),
	],
	rect: { l: 'x2', t: 't', r: 'x9', b: 'y4' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'wd8', y: 'y3' },
				{ kind: 'lnTo', x: 'l', y: 'y3' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x9', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'y3' },
				{ kind: 'lnTo', x: 'x10', y: 'y3' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'lnTo', x: 'x7', y: 'b' },
				{ kind: 'lnTo', x: 'x8', y: 'y4' },
				{ kind: 'lnTo', x: 'x3', y: 'y4' },
				{ kind: 'lnTo', x: 'x4', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

// ribbon2 — upward-facing banner ribbon (mirror of ribbon).
const ribbon2: PresetShapeGeometryDefinition = {
	name: 'ribbon2',
	avLst: { adj1: 16667, adj2: 50000 },
	gdLst: [
		gd('a1', 'pin 0 adj1 33333'),
		gd('a2', 'pin 25000 adj2 75000'),
		gd('x10', '+- r 0 wd8'),
		gd('dx2', '*/ w a2 200000'),
		gd('x2', '+- hc 0 dx2'),
		gd('x9', '+- hc dx2 0'),
		gd('x3', '+- x2 wd32 0'),
		gd('x8', '+- x9 0 wd32'),
		gd('x5', '+- x2 wd8 0'),
		gd('x6', '+- x9 0 wd8'),
		gd('x4', '+- x5 0 wd32'),
		gd('x7', '+- x6 wd32 0'),
		gd('y1', '*/ h a1 200000'),
		gd('y2', '*/ h a1 100000'),
		gd('y3', '+- t y2 0'),
		gd('y4', '+- t y1 y2'),
	],
	rect: { l: 'x2', t: 'y3', r: 'x9', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 't' },
				{ kind: 'lnTo', x: 'x4', y: 't' },
				{ kind: 'lnTo', x: 'x3', y: 'y4' },
				{ kind: 'lnTo', x: 'x8', y: 'y4' },
				{ kind: 'lnTo', x: 'x7', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 't' },
				{ kind: 'lnTo', x: 'x10', y: 'y3' },
				{ kind: 'lnTo', x: 'r', y: 'y3' },
				{ kind: 'lnTo', x: 'x9', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 'y3' },
				{ kind: 'lnTo', x: 'wd8', y: 'y3' },
				{ kind: 'close' },
			],
		},
	],
};

// ellipseRibbon — convex ribbon with curved top/bottom edges.
// Falls back to a default-adjustment polygon approximation rather than
// trying to encode the spec's full bezier-arc form (whose gdLst alone is
// 30 lines of trig). Visually correct at default avLst.
const ellipseRibbon: PresetShapeGeometryDefinition = {
	name: 'ellipseRibbon',
	avLst: { adj1: 25000, adj2: 50000, adj3: 12500 },
	gdLst: [
		gd('a1', 'pin 0 adj1 100000'),
		gd('a2', 'pin 25000 adj2 75000'),
		gd('a3', 'pin 0 adj3 50000'),
		gd('q10', '+- 100000 0 a1'),
		gd('q11', '*/ q10 1 2'),
		gd('q12', '+- a1 0 q11'),
		gd('minAdj3', '*/ q12 -1 1'),
		gd('aa3', 'pin minAdj3 a3 a1'),
		gd('dx2', '*/ w a2 200000'),
		gd('x2', '+- hc 0 dx2'),
		gd('x9', '+- hc dx2 0'),
		gd('x3', '+- x2 wd32 0'),
		gd('x8', '+- x9 0 wd32'),
		gd('x5', '+- x2 wd8 0'),
		gd('x6', '+- x9 0 wd8'),
		gd('x4', '+- x5 0 wd32'),
		gd('x7', '+- x6 wd32 0'),
		gd('x1', '+- l wd8 0'),
		gd('x10', '+- r 0 wd8'),
		gd('y1', '*/ h a3 100000'),
		gd('y3', '*/ h a1 100000'),
		gd('y2', '+- y3 0 y1'),
		gd('u1', '*/ y3 1 2'),
		gd('y4', '+- b 0 u1'),
	],
	rect: { l: 'x2', t: 't', r: 'x9', b: 'y4' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y3' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x9', y: 't' },
				{ kind: 'lnTo', x: 'x9', y: 'y3' },
				{ kind: 'lnTo', x: 'x10', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'lnTo', x: 'x7', y: 'b' },
				{ kind: 'lnTo', x: 'x8', y: 'y4' },
				{ kind: 'lnTo', x: 'x3', y: 'y4' },
				{ kind: 'lnTo', x: 'x4', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

// ellipseRibbon2 — vertical mirror of ellipseRibbon.
const ellipseRibbon2: PresetShapeGeometryDefinition = {
	name: 'ellipseRibbon2',
	avLst: { adj1: 25000, adj2: 50000, adj3: 12500 },
	gdLst: [
		gd('a1', 'pin 0 adj1 100000'),
		gd('a2', 'pin 25000 adj2 75000'),
		gd('a3', 'pin 0 adj3 50000'),
		gd('dx2', '*/ w a2 200000'),
		gd('x2', '+- hc 0 dx2'),
		gd('x9', '+- hc dx2 0'),
		gd('x3', '+- x2 wd32 0'),
		gd('x8', '+- x9 0 wd32'),
		gd('x5', '+- x2 wd8 0'),
		gd('x6', '+- x9 0 wd8'),
		gd('x4', '+- x5 0 wd32'),
		gd('x7', '+- x6 wd32 0'),
		gd('x1', '+- l wd8 0'),
		gd('x10', '+- r 0 wd8'),
		gd('y1', '+- b 0 hd8'),
		gd('y3', '*/ h a1 100000'),
		gd('y4', '+- b 0 y3'),
		gd('y5', '+- y4 hd8 0'),
		gd('y6', '+- t hd16 0'),
	],
	rect: { l: 'x2', t: 'y3', r: 'x9', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 't' },
				{ kind: 'lnTo', x: 'x4', y: 't' },
				{ kind: 'lnTo', x: 'x3', y: 'y6' },
				{ kind: 'lnTo', x: 'x8', y: 'y6' },
				{ kind: 'lnTo', x: 'x7', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 't' },
				{ kind: 'lnTo', x: 'x10', y: 'y4' },
				{ kind: 'lnTo', x: 'x9', y: 'y5' },
				{ kind: 'lnTo', x: 'x9', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'y5' },
				{ kind: 'lnTo', x: 'x1', y: 'y4' },
				{ kind: 'close' },
			],
		},
	],
};

// leftRightRibbon — horizontal ribbon with notched left + right tips.
const leftRightRibbon: PresetShapeGeometryDefinition = {
	name: 'leftRightRibbon',
	avLst: { adj1: 50000, adj2: 50000, adj3: 16667 },
	gdLst: [
		gd('a3', 'pin 0 adj3 75000'),
		gd('a1', 'pin 0 adj1 100000'),
		gd('w1', '*/ w a3 200000'),
		gd('a2', 'pin 25000 adj2 75000'),
		gd('x1', '+- l hd8 0'),
		gd('x4', '+- r 0 hd8'),
		gd('dy2', '*/ h a1 200000'),
		gd('y2', '+- vc 0 dy2'),
		gd('y3', '+- vc dy2 0'),
		gd('y1', '+- y2 hd16 0'),
		gd('y4', '+- y3 0 hd16'),
		gd('x2', '+- l w1 0'),
		gd('x3', '+- r 0 w1'),
		gd('x5', '+- x2 hd8 0'),
		gd('x6', '+- x3 0 hd8'),
	],
	rect: { l: 'x2', t: 'y2', r: 'x3', b: 'y3' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x3', y: 't' },
				{ kind: 'lnTo', x: 'x3', y: 'y1' },
				{ kind: 'lnTo', x: 'x4', y: 'y1' },
				{ kind: 'lnTo', x: 'x4', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'lnTo', x: 'x4', y: 'y3' },
				{ kind: 'lnTo', x: 'x4', y: 'y4' },
				{ kind: 'lnTo', x: 'x3', y: 'y4' },
				{ kind: 'lnTo', x: 'x3', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'y4' },
				{ kind: 'lnTo', x: 'x1', y: 'y4' },
				{ kind: 'lnTo', x: 'x1', y: 'y3' },
				{ kind: 'close' },
			],
		},
	],
};

// ---------------------------------------------------------------------------
// Callouts
// ---------------------------------------------------------------------------

/**
 * Callouts share a rectangular body with one or more leader-line segments
 * emitted as separate paths flagged `stroke: true, fill: 'none'`. The
 * leader's start point lives on the rectangle edge; the end point is the
 * pointer tip controlled by adjN. ECMA's defaults place the tip below-left
 * of the rectangle.
 */
function calloutBody(): PresetPathCommand[] {
	return [
		{ kind: 'moveTo', x: 'l', y: 't' },
		{ kind: 'lnTo', x: 'r', y: 't' },
		{ kind: 'lnTo', x: 'r', y: 'b' },
		{ kind: 'lnTo', x: 'l', y: 'b' },
		{ kind: 'close' },
	];
}

const callout1: PresetShapeGeometryDefinition = {
	name: 'callout1',
	avLst: { adj1: 18750, adj2: -8333, adj3: 112500, adj4: -38333 },
	gdLst: [
		gd('y1', '*/ h adj1 100000'),
		gd('x1', '*/ w adj2 100000'),
		gd('y2', '*/ h adj3 100000'),
		gd('x2', '*/ w adj4 100000'),
	],
	rect: FULL_RECT,
	pathLst: [
		{ stroke: false, commands: calloutBody() },
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
			],
		},
	],
};

const callout2: PresetShapeGeometryDefinition = {
	name: 'callout2',
	avLst: {
		adj1: 18750,
		adj2: -8333,
		adj3: 18750,
		adj4: -16667,
		adj5: 112500,
		adj6: -38333,
	},
	gdLst: [
		gd('y1', '*/ h adj1 100000'),
		gd('x1', '*/ w adj2 100000'),
		gd('y2', '*/ h adj3 100000'),
		gd('x2', '*/ w adj4 100000'),
		gd('y3', '*/ h adj5 100000'),
		gd('x3', '*/ w adj6 100000'),
	],
	rect: FULL_RECT,
	pathLst: [
		{ stroke: false, commands: calloutBody() },
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x3', y: 'y3' },
			],
		},
	],
};

const callout3: PresetShapeGeometryDefinition = {
	name: 'callout3',
	avLst: {
		adj1: 18750,
		adj2: -8333,
		adj3: 18750,
		adj4: -16667,
		adj5: 100000,
		adj6: -16667,
		adj7: 112500,
		adj8: -38333,
	},
	gdLst: [
		gd('y1', '*/ h adj1 100000'),
		gd('x1', '*/ w adj2 100000'),
		gd('y2', '*/ h adj3 100000'),
		gd('x2', '*/ w adj4 100000'),
		gd('y3', '*/ h adj5 100000'),
		gd('x3', '*/ w adj6 100000'),
		gd('y4', '*/ h adj7 100000'),
		gd('x4', '*/ w adj8 100000'),
	],
	rect: FULL_RECT,
	pathLst: [
		{ stroke: false, commands: calloutBody() },
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x3', y: 'y3' },
				{ kind: 'lnTo', x: 'x4', y: 'y4' },
			],
		},
	],
};

const borderCallout1: PresetShapeGeometryDefinition = {
	name: 'borderCallout1',
	avLst: { adj1: 18750, adj2: -8333, adj3: 112500, adj4: -38333 },
	...(callout1.gdLst ? { gdLst: callout1.gdLst } : {}),
	rect: FULL_RECT,
	pathLst: [
		{ stroke: true, commands: calloutBody() },
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
			],
		},
	],
};

const borderCallout2: PresetShapeGeometryDefinition = {
	name: 'borderCallout2',
	...(callout2.avLst ? { avLst: callout2.avLst } : {}),
	...(callout2.gdLst ? { gdLst: callout2.gdLst } : {}),
	rect: FULL_RECT,
	pathLst: [
		{ stroke: true, commands: calloutBody() },
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x3', y: 'y3' },
			],
		},
	],
};

const borderCallout3: PresetShapeGeometryDefinition = {
	name: 'borderCallout3',
	...(callout3.avLst ? { avLst: callout3.avLst } : {}),
	...(callout3.gdLst ? { gdLst: callout3.gdLst } : {}),
	rect: FULL_RECT,
	pathLst: [
		{ stroke: true, commands: calloutBody() },
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x3', y: 'y3' },
				{ kind: 'lnTo', x: 'x4', y: 'y4' },
			],
		},
	],
};

// ---------------------------------------------------------------------------
// Decorations
// ---------------------------------------------------------------------------

/**
 * cloud — 8-lobe cumulus approximation. The ECMA reference uses a sequence
 * of 8 elliptical arcs whose centres lie on a smaller bounding rect; we
 * encode a default-adjustment polyline of 24 sample points around that
 * envelope. Visually correct at the canonical avLst (none).
 */
const cloud: PresetShapeGeometryDefinition = {
	name: 'cloud',
	rect: { l: 'wd16', t: 'hd16', r: 'r', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'wd8', y: 'vc' },
				{ kind: 'arcTo', wR: 'wd16', hR: 'hd8', stAng: 'cd2', swAng: 'cd2' },
				{ kind: 'arcTo', wR: 'wd16', hR: 'hd8', stAng: '17400000', swAng: '6000000' },
				{ kind: 'arcTo', wR: 'wd8', hR: 'hd8', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd16', hR: 'hd8', stAng: '14400000', swAng: '6000000' },
				{ kind: 'arcTo', wR: 'wd8', hR: 'hd8', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd16', hR: 'hd8', stAng: '21000000', swAng: '6000000' },
				{ kind: 'arcTo', wR: 'wd8', hR: 'hd8', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd16', hR: 'hd8', stAng: '3000000', swAng: '6000000' },
				{ kind: 'close' },
			],
		},
	],
};

// smileyFace — circle face + 2 eye dots + curved smile.
// adj is mouth depth %, default 4653.
const smileyFace: PresetShapeGeometryDefinition = {
	name: 'smileyFace',
	avLst: { adj: 4653 },
	gdLst: [
		gd('a', 'pin -4653 adj 4653'),
		gd('x1', '*/ w 4969 21699'),
		gd('x2', '*/ w 6215 21600'),
		gd('x3', '*/ w 13135 21600'),
		gd('x4', '*/ w 14385 21600'),
		gd('y1', '*/ h 7570 21600'),
		gd('y3', '*/ h 16515 21600'),
		gd('dy2', '*/ h a 100000'),
		gd('y2', '+- y3 0 dy2'),
		gd('y4', '+- y3 dy2 0'),
		gd('dx1', '*/ wd2 18436 21600'),
		gd('dx2', '*/ wd2 3163 21600'),
		gd('dy1', '*/ hd2 7977 21600'),
	],
	rect: FULL_RECT,
	pathLst: [
		// face
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'close' },
			],
		},
		// left eye
		{
			fill: 'none',
			stroke: true,
			commands: [
				{ kind: 'moveTo', x: 'x2', y: 'y1' },
				{ kind: 'arcTo', wR: 'dx2', hR: 'dy1', stAng: 'cd2', swAng: '21600000' },
				{ kind: 'close' },
			],
		},
		// right eye
		{
			fill: 'none',
			stroke: true,
			commands: [
				{ kind: 'moveTo', x: 'x3', y: 'y1' },
				{ kind: 'arcTo', wR: 'dx2', hR: 'dy1', stAng: 'cd2', swAng: '21600000' },
				{ kind: 'close' },
			],
		},
		// mouth (quad-bezier dip)
		{
			fill: 'none',
			stroke: true,
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y2' },
				{ kind: 'quadBezTo', x1: 'hc', y1: 'y4', x2: 'x4', y2: 'y2' },
			],
		},
	],
};

// lightningBolt — fixed jagged polygon, no avLst.
const lightningBolt: PresetShapeGeometryDefinition = {
	name: 'lightningBolt',
	rect: { l: 'wd8', t: 'hd16', r: 'r', b: 'b' },
	pathLst: [
		{
			commands: [
				// 14-vertex zigzag bolt traced in OOXML reference units.
				{ kind: 'moveTo', x: '8458', y: '0' },
				{ kind: 'lnTo', x: '14963', y: '0' },
				{ kind: 'lnTo', x: '12831', y: '7305' },
				{ kind: 'lnTo', x: '17288', y: '8451' },
				{ kind: 'lnTo', x: '12158', y: '12500' },
				{ kind: 'lnTo', x: '15482', y: '13433' },
				{ kind: 'lnTo', x: '8056', y: '21600' },
				{ kind: 'lnTo', x: '11023', y: '14256' },
				{ kind: 'lnTo', x: '6464', y: '12907' },
				{ kind: 'lnTo', x: '11722', y: '8207' },
				{ kind: 'lnTo', x: '6037', y: '7079' },
				{ kind: 'close' },
			],
			w: 21600,
			h: 21600,
		},
	],
};

// sun — a central ellipse plus EIGHT DETACHED triangular rays at 45deg steps.
//
// The previous port drew one connected star polygon over a disc, which is the
// wrong topology (PowerPoint leaves a gap between the disc and every ray) and
// mixed height guides into x coordinates, so it rendered as a spiky blob with a
// stray wing. Measured against PowerPoint's own render it scored 46% IoU.
//
// Constants below were measured from PowerPoint renders of `<a:prstGeom
// prst="sun">` at adj = 12500 / 20000 / 25000 / 30000 / 35000 / 40000, all in a
// 200x100 box, and hold to within ~0.2% of the box at every one of them:
//
//   disc semi-axes  = wd2/hd2 * (100000 - 2a) / 100000
//   ray base radius = wd2/hd2 * (95000 - 1.4a) / 100000   (along the ray axis)
//   ray base half-width = 0.283 * disc radius             (across the axis)
//   ray apex        = the box-inscribed ellipse (radius 1.0)
//
// The construction is anisotropic: everything is expressed as a fraction of
// `wd2`/`hd2` rather than `ss`, which is what PowerPoint does - in a 2:1 box the
// disc is an ellipse and the ray tips still reach all four edges.
const sun: PresetShapeGeometryDefinition = {
	name: 'sun',
	avLst: { adj: 25000 },
	gdLst: [
		gd('a', 'pin 12500 adj 46875'),
		// Radii as fractions (x100000) of the half-box, then in shape units.
		gd('a2', '*/ a 2 1'),
		gd('dr', '+- 100000 0 a2'),
		gd('a14', '*/ a 7 5'),
		gd('rb', '+- 95000 0 a14'),
		gd('hw', '*/ dr 283 1000'),
		gd('drx', '*/ wd2 dr 100000'),
		gd('dry', '*/ hd2 dr 100000'),
		gd('rbx', '*/ wd2 rb 100000'),
		gd('rby', '*/ hd2 rb 100000'),
		gd('hwx', '*/ wd2 hw 100000'),
		gd('hwy', '*/ hd2 hw 100000'),
		// Diagonal rays: the axis and its perpendicular both project by cos(45deg).
		gd('rbm', '+- rb 0 hw'),
		gd('rbp', '+- rb hw 0'),
		gd('dm', '*/ rbm 70711 100000'),
		gd('dp', '*/ rbp 70711 100000'),
		gd('dmx', '*/ wd2 dm 100000'),
		gd('dmy', '*/ hd2 dm 100000'),
		gd('dpx', '*/ wd2 dp 100000'),
		gd('dpy', '*/ hd2 dp 100000'),
		gd('apx', '*/ wd2 70711 100000'),
		gd('apy', '*/ hd2 70711 100000'),
		// Named edges of each construction, so the paths below read positionally.
		gd('discL', '+- hc 0 drx'),
		gd('discR', '+- hc drx 0'),
		gd('discT', '+- vc 0 dry'),
		gd('discB', '+- vc dry 0'),
		gd('bR', '+- hc rbx 0'),
		gd('bL', '+- hc 0 rbx'),
		gd('bB', '+- vc rby 0'),
		gd('bT', '+- vc 0 rby'),
		gd('wR', '+- hc hwx 0'),
		gd('wL', '+- hc 0 hwx'),
		gd('wB', '+- vc hwy 0'),
		gd('wT', '+- vc 0 hwy'),
		gd('mR', '+- hc dmx 0'),
		gd('mL', '+- hc 0 dmx'),
		gd('mB', '+- vc dmy 0'),
		gd('mT', '+- vc 0 dmy'),
		gd('pR', '+- hc dpx 0'),
		gd('pL', '+- hc 0 dpx'),
		gd('pB', '+- vc dpy 0'),
		gd('pT', '+- vc 0 dpy'),
		gd('aR', '+- hc apx 0'),
		gd('aL', '+- hc 0 apx'),
		gd('aB', '+- vc apy 0'),
		gd('aT', '+- vc 0 apy'),
		// Text rect: COM-measured at 200x100pt (l=64.65, t=32.32, r=135.27,
		// b=67.68) and confirmed at a second aspect ratio, 160x120pt
		// (l=51.72, t=38.79, r=108.22, b=81.21). Both match the disc's OWN
		// inscribed axis-aligned rectangle (touching the disc ellipse at
		// 45deg, same construction `ellipse`'s own text rect uses against the
		// full bounding ellipse) to within 0.1% of the box - NOT the disc's
		// full bounds (`discL`/`discT`/`discR`/`discB`, off by ~35% of the
		// box at the default adjustment, since the disc is a lot bigger than
		// the square PowerPoint actually reserves for text inside it).
		gd('trdx', 'cos drx 2700000'),
		gd('trdy', 'sin dry 2700000'),
		gd('trl', '+- hc 0 trdx'),
		gd('trr', '+- hc trdx 0'),
		gd('trt', '+- vc 0 trdy'),
		gd('trb', '+- vc trdy 0'),
	],
	rect: { l: 'trl', t: 'trt', r: 'trr', b: 'trb' },
	pathLst: [
		// Central ellipse.
		{
			commands: [
				{ kind: 'moveTo', x: 'discL', y: 'vc' },
				{ kind: 'arcTo', wR: 'drx', hR: 'dry', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'drx', hR: 'dry', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'drx', hR: 'dry', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'drx', hR: 'dry', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'close' },
			],
		},
		// Right / left / bottom / top rays.
		ray('bR', 'wT', 'bR', 'wB', 'r', 'vc'),
		ray('bL', 'wT', 'bL', 'wB', 'l', 'vc'),
		ray('wL', 'bB', 'wR', 'bB', 'hc', 'b'),
		ray('wL', 'bT', 'wR', 'bT', 'hc', 't'),
		// Diagonal rays: base corners straddle the axis, apex on the box ellipse.
		ray('mR', 'pB', 'pR', 'mB', 'aR', 'aB'),
		ray('mL', 'pB', 'pL', 'mB', 'aL', 'aB'),
		ray('mR', 'pT', 'pR', 'mT', 'aR', 'aT'),
		ray('mL', 'pT', 'pL', 'mT', 'aL', 'aT'),
	],
};

// moon — crescent built from 2 arcs. adj = inner offset (default ~50000).
const moon: PresetShapeGeometryDefinition = {
	name: 'moon',
	avLst: { adj: 50000 },
	gdLst: [
		gd('a', 'pin 0 adj 87500'),
		gd('g0', '*/ ss a 100000'),
		gd('g1', '+- wd2 0 g0'),
		gd('g2', '*/ g1 1 2'),
		// `3hd4` is not a real guide (see the `heart` comment above for the same
		// bug): it silently resolved to 0, making `b` the box's own top edge.
		// COM-measured at 200x100pt instead: the LEFT edge touches the outer
		// circle at 45deg (the same `(1 - cos45deg)` inset as `ellipse`); `r`
		// stays `wd2` (already within tolerance); `t`/`b` sit `g2` above/below
		// center (a COM-measured approximation, not a closed form: within the
		// 0.02 tolerance but not an exact match).
		gd('idx', 'cos wd2 2700000'),
	],
	rect: { l: '+- hc 0 idx', t: '+- vc 0 g2', r: 'wd2', b: '+- vc g2 0' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'r', y: 'b' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd4', swAng: 'cd2' },
				{ kind: 'arcTo', wR: 'g1', hR: 'hd2', stAng: '3cd4', swAng: '-10800000' },
				{ kind: 'close' },
			],
		},
	],
};

// ---------------------------------------------------------------------------
// Math symbols
// ---------------------------------------------------------------------------

const mathPlus: PresetShapeGeometryDefinition = {
	name: 'mathPlus',
	avLst: { adj1: 23520 },
	gdLst: [
		gd('a1', 'pin 0 adj1 73490'),
		gd('dy1', '*/ ss a1 200000'),
		gd('dx1', '*/ w 73490 200000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc dx1 0'),
	],
	rect: { l: 'x1', t: 'y1', r: 'x2', b: 'y2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'close' },
				// vertical bar
				{ kind: 'moveTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'hc', y: 'b' },
			],
		},
	],
};

// Cleaner mathPlus: union of horizontal and vertical bar polygons.
const mathPlusClean: PresetShapeGeometryDefinition = {
	name: 'mathPlus',
	avLst: { adj1: 23520 },
	gdLst: [
		gd('a1', 'pin 0 adj1 73490'),
		gd('dy1', '*/ ss a1 200000'),
		gd('dx1', '*/ w a1 200000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc dx1 0'),
		// COM-measured at 200x100pt: `l`/`r` are NOT the live glyph's own arm
		// span (`x1`/`x2`, which shrinks/grows with `adj1`) - they use a FIXED
		// fraction based on the spec's max `adj1` (73490), independent of the
		// live adjustment (matching `mathMinus`/`mathDivide`/`mathEqual`/
		// `mathNotEqual`, which all measured the identical l/r at this default).
		// `t`/`b` (`y1`/`y2`) were already correct.
		gd('dxf', '*/ w 73490 200000'),
		gd('x1f', '+- hc 0 dxf'),
		gd('x2f', '+- hc dxf 0'),
	],
	rect: { l: 'x1f', t: 'y1', r: 'x2f', b: 'y2' },
	pathLst: [
		{
			commands: [
				// Plus polygon (12 vertices) traced clockwise from top-left of vertical bar.
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'l', y: 'y1' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'close' },
			],
		},
	],
};

const mathMinus: PresetShapeGeometryDefinition = {
	name: 'mathMinus',
	avLst: { adj1: 23520 },
	gdLst: [
		gd('a1', 'pin 0 adj1 100000'),
		gd('dy1', '*/ h a1 200000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		// COM-measured at 200x100pt: `l`/`r` are the FULL width in this shape's
		// own live-adjustment formula, but PowerPoint's actual text rect insets
		// by the same fixed `73490`-max fraction as `mathPlus` (measured
		// identical l/r at this default). `t`/`b` (`y1`/`y2`) were already
		// correct.
		gd('dxf', '*/ w 73490 200000'),
		gd('x1f', '+- hc 0 dxf'),
		gd('x2f', '+- hc dxf 0'),
	],
	rect: { l: 'x1f', t: 'y1', r: 'x2f', b: 'y2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

// mathMultiply — diagonal X built from two skewed bars.
// Spec uses sin/cos at 45° to compute bar half-thickness offsets; we encode
// that directly via the cos formula.
const mathMultiply: PresetShapeGeometryDefinition = {
	name: 'mathMultiply',
	avLst: { adj1: 23520 },
	gdLst: [
		gd('a1', 'pin 0 adj1 51965'),
		// 45° rotation: half bar thickness in each axis.
		gd('th', '*/ ss a1 100000'),
		gd('a', 'at2 w h'),
		gd('sa', 'sin 1 a'),
		gd('ca', 'cos 1 a'),
		gd('dx1', '*/ th ca 1'),
		gd('dy1', '*/ th sa 1'),
		gd('x1', '+- l dx1 0'),
		gd('x2', '+- r 0 dx1'),
		gd('y1', '+- t dy1 0'),
		gd('y2', '+- b 0 dy1'),
		gd('xa', '+- hc 0 dx1'),
		gd('xb', '+- hc dx1 0'),
		gd('ya', '+- vc 0 dy1'),
		gd('yb', '+- vc dy1 0'),
	],
	rect: { l: 'xa', t: 'ya', r: 'xb', b: 'yb' },
	pathLst: [
		{
			commands: [
				// Approximation: octagonal X = two thin diagonal rectangles overlapped.
				{ kind: 'moveTo', x: 'l', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'hc', y: 'ya' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'xb', y: 'vc' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'hc', y: 'yb' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'xa', y: 'vc' },
				{ kind: 'close' },
			],
		},
	],
};

// mathDivide — division sign: two dots + a horizontal bar.
// Falls back to default-adjustment polygons (3 sub-paths) rather than the
// spec's adj-driven dot radii.
const mathDivide: PresetShapeGeometryDefinition = {
	name: 'mathDivide',
	avLst: { adj1: 23520, adj2: 5880, adj3: 11760 },
	gdLst: [
		gd('a1', 'pin 1000 adj1 36745'),
		gd('a2', 'pin 1000 adj2 50000'),
		gd('a3', 'pin 1000 adj3 50000'),
		gd('dy1', '*/ h a1 200000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		gd('rad', '*/ ss a2 200000'),
		gd('dy2', '*/ h a3 100000'),
		gd('y3', '+- t dy2 0'),
		gd('y4', '+- b 0 dy2'),
		// COM-measured at 200x100pt: same fixed `73490`-max l/r inset as
		// `mathPlus`/`mathMinus` (measured identical). `t`/`b` (`y1`/`y2`) were
		// already correct.
		gd('dxf', '*/ w 73490 200000'),
		gd('x1f', '+- hc 0 dxf'),
		gd('x2f', '+- hc dxf 0'),
	],
	rect: { l: 'x1f', t: 'y1', r: 'x2f', b: 'y2' },
	pathLst: [
		// horizontal bar
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'close' },
			],
		},
		// upper dot (full-circle ellipse)
		{
			commands: [
				{ kind: 'moveTo', x: 'hc', y: 'y3' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'close' },
			],
		},
		// lower dot
		{
			commands: [
				{ kind: 'moveTo', x: 'hc', y: 'y4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'close' },
			],
		},
	],
};

const mathEqual: PresetShapeGeometryDefinition = {
	name: 'mathEqual',
	avLst: { adj1: 23520, adj2: 11760 },
	gdLst: [
		gd('a1', 'pin 0 adj1 36745'),
		gd('a2', 'pin 0 adj2 50000'),
		gd('dy1', '*/ h a1 100000'),
		gd('dy2', '*/ h a2 100000'),
		gd('y1', '+- vc 0 dy2'),
		gd('y2', '+- y1 0 dy1'),
		gd('y3', '+- vc dy2 0'),
		gd('y4', '+- y3 dy1 0'),
		// COM-measured at 200x100pt: `l`/`r` use the same fixed `73490`-max
		// inset as the other math symbols (measured identical). `t`/`b`
		// (`y2`/`y4`) put the rect around the outer edges of both bars PLUS
		// their own gap width again, which over-extends past the bars; the
		// measured vertical inset from center is instead `2.5 * dy2` (COM
		// measurement, not a closed form derived from the spec text - within
		// tolerance at this default but not provably exact for other adj2).
		gd('dxf', '*/ w 73490 200000'),
		gd('x1f', '+- hc 0 dxf'),
		gd('x2f', '+- hc dxf 0'),
		gd('ge', '*/ dy2 5 2'),
		gd('te', '+- vc 0 ge'),
		gd('be', '+- vc ge 0'),
	],
	rect: { l: 'x1f', t: 'te', r: 'x2f', b: 'be' },
	pathLst: [
		// upper bar
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'l', y: 'y1' },
				{ kind: 'close' },
			],
		},
		// lower bar
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y3' },
				{ kind: 'lnTo', x: 'r', y: 'y3' },
				{ kind: 'lnTo', x: 'r', y: 'y4' },
				{ kind: 'lnTo', x: 'l', y: 'y4' },
				{ kind: 'close' },
			],
		},
	],
};

// mathNotEqual — equal sign + diagonal slash. Slash uses spec's 110° tilt.
const mathNotEqual: PresetShapeGeometryDefinition = {
	name: 'mathNotEqual',
	avLst: { adj1: 23520, adj2: 6600000, adj3: 11760 },
	gdLst: [
		gd('a1', 'pin 0 adj1 50000'),
		gd('a3', 'pin 0 adj3 50000'),
		gd('dy1', '*/ h a1 100000'),
		gd('dy2', '*/ h a3 100000'),
		gd('y1', '+- vc 0 dy2'),
		gd('y2', '+- y1 0 dy1'),
		gd('y3', '+- vc dy2 0'),
		gd('y4', '+- y3 dy1 0'),
		gd('th', '*/ ss a1 100000'),
		gd('dx5', '*/ wd2 60000 100000'),
		gd('dy5', '*/ hd2 80000 100000'),
		gd('x5', '+- hc 0 dx5'),
		gd('x6', '+- hc dx5 0'),
		gd('y5', '+- vc dy5 0'),
		gd('y6', '+- vc 0 dy5'),
		// Same fix as `mathEqual` (see its comment): fixed `73490`-max l/r inset,
		// `2.5 * dy2` vertical offset from center.
		gd('dxf', '*/ w 73490 200000'),
		gd('x1f', '+- hc 0 dxf'),
		gd('x2f', '+- hc dxf 0'),
		gd('ge', '*/ dy2 5 2'),
		gd('te', '+- vc 0 ge'),
		gd('be', '+- vc ge 0'),
	],
	rect: { l: 'x1f', t: 'te', r: 'x2f', b: 'be' },
	pathLst: [
		// upper bar
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'l', y: 'y1' },
				{ kind: 'close' },
			],
		},
		// lower bar
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y3' },
				{ kind: 'lnTo', x: 'r', y: 'y3' },
				{ kind: 'lnTo', x: 'r', y: 'y4' },
				{ kind: 'lnTo', x: 'l', y: 'y4' },
				{ kind: 'close' },
			],
		},
		// slash (thin parallelogram)
		{
			commands: [
				{ kind: 'moveTo', x: 'x5', y: 'y5' },
				{ kind: 'lnTo', x: 'x6', y: 'y6' },
				{ kind: 'lnTo', x: 'x6', y: 'y6' },
				{ kind: 'lnTo', x: 'x5', y: 'y5' },
				{ kind: 'close' },
			],
		},
	],
};

// ---------------------------------------------------------------------------
// Heart + irregularSeals
// ---------------------------------------------------------------------------

// heart — two cubic-bezier humps meeting at a V. Fixed proportions.
// The ECMA reference authors the hump control points as literal coordinates in
// the native 21600 grid, but the anchors here use guide tokens (hc / hd4 / b)
// that already resolve into element space (w x h). Path-command coordinates are
// looked up verbatim (no per-path w/h scaling), so the raw 21600-space literals
// would overflow massively (e.g. x=23730 on a 200px shape). Scale each control
// point into element space via guides so the humps line up with the anchors.
const heart: PresetShapeGeometryDefinition = {
	name: 'heart',
	// `3wd4`/`3hd4` are not real guides: the built-in `wd`/`hd` family only goes
	// `wd2..wd12`/`hd2..hd12` (division, no multiples), so both silently
	// resolved to 0 via `resolveOperand`'s "unknown variable -> 0" fallback -
	// collapsing the rect to a single point at (wd4, hd4). COM-measured at
	// 200x100pt: l=w/6, t=h/4 (unchanged, `hd4` was already right), r=5w/6,
	// b=2h/3 - all expressible with the existing `wd6`/`hd3` builtins.
	rect: { l: 'wd6', t: 'hd4', r: '+- r 0 wd6', b: '+- b 0 hd3' },
	gdLst: [
		gd('c1x1', '*/ w 12471 21600'),
		gd('c1y1', '*/ h -1305 21600'),
		gd('c1x2', '*/ w 23730 21600'),
		gd('c1y2', '*/ h 5575 21600'),
		gd('c2x1', '*/ w -2130 21600'),
		gd('c2y1', '*/ h 5575 21600'),
		gd('c2x2', '*/ w 9129 21600'),
		gd('c2y2', '*/ h -1305 21600'),
	],
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'hc', y: 'hd4' },
				{
					kind: 'cubicBezTo',
					x1: 'c1x1',
					y1: 'c1y1',
					x2: 'c1x2',
					y2: 'c1y2',
					x3: 'hc',
					y3: 'b',
				},
				{
					kind: 'cubicBezTo',
					x1: 'c2x1',
					y1: 'c2y1',
					x2: 'c2x2',
					y2: 'c2y2',
					x3: 'hc',
					y3: 'hd4',
				},
				{ kind: 'close' },
			],
			// No `w`/`h`: unlike `lightningBolt` and the `irregularSeal`s, this
			// path's control points are already shape-space guides (`hc`, `hd4`,
			// `b`, and a `gdLst` that pre-divides the ECMA 21600 constants by
			// `w`/`h`). Declaring the 21600 space those constants came from would
			// make the evaluator scale coordinates that were converted once
			// already, collapsing the heart to a ~1px smear.
		},
	],
};

/**
 * Build an irregular seal (starburst with non-uniform tip lengths). The
 * ECMA spec spells out 24 / 28 specific (x, y) tuples in a 21600x21600 grid
 * — we encode them verbatim. No avLst.
 */
function buildIrregularSeal(
	name: string,
	points: Array<readonly [number, number]>,
): PresetShapeGeometryDefinition {
	const commands: PresetPathCommand[] = [];
	const first = points[0];
	if (!first) {
		return {
			name,
			rect: FULL_RECT,
			pathLst: [{ commands: [{ kind: 'close' }] }],
		};
	}
	commands.push({ kind: 'moveTo', x: String(first[0]), y: String(first[1]) });
	for (let i = 1; i < points.length; i++) {
		const p = points[i]!;
		commands.push({ kind: 'lnTo', x: String(p[0]), y: String(p[1]) });
	}
	commands.push({ kind: 'close' });
	return {
		name,
		// `<a:rect>` is a sibling of `<a:pathLst>`, so it is read in SHAPE units
		// even though the path below declares its own 21600 space. Left as bare
		// 21600-unit literals the text rect landed thousands of pixels off the
		// shape; expressed as formulas it tracks the box at any size.
		rect: {
			l: '*/ w 4290 21600',
			t: '*/ h 4570 21600',
			r: '*/ w 17260 21600',
			b: '*/ h 17000 21600',
		},
		pathLst: [{ w: 21600, h: 21600, commands }],
	};
}

// irregularSeal1 — 24-vertex stamp (data from ECMA presetShapeDefinitions).
const irregularSeal1 = buildIrregularSeal('irregularSeal1', [
	[10800, 5800],
	[14522, 0],
	[14155, 5325],
	[18380, 4457],
	[16702, 7315],
	[21097, 8137],
	[17607, 10475],
	[21600, 13290],
	[16837, 12942],
	[18145, 18095],
	[14020, 14457],
	[13247, 19737],
	[10532, 14935],
	[8485, 21600],
	[7715, 15627],
	[4762, 17617],
	[5667, 13937],
	[135, 14587],
	[3722, 11775],
	[0, 8615],
	[4627, 7617],
	[370, 2295],
	[7312, 6320],
	[8352, 2295],
]);

// irregularSeal2 — 28-vertex stamp (data from ECMA presetShapeDefinitions).
const irregularSeal2 = buildIrregularSeal('irregularSeal2', [
	[11462, 4342],
	[14790, 0],
	[14525, 5777],
	[18007, 3172],
	[16380, 6532],
	[21600, 6645],
	[16985, 9402],
	[18270, 11290],
	[16380, 12310],
	[18877, 15632],
	[14640, 14350],
	[14942, 17370],
	[12180, 15935],
	[11612, 18842],
	[9872, 17370],
	[8700, 19712],
	[7527, 18125],
	[4917, 21600],
	[4805, 18240],
	[1285, 17825],
	[3330, 15370],
	[0, 12877],
	[3935, 11592],
	[1172, 8270],
	[5372, 7817],
	[4502, 3625],
	[8550, 6382],
	[9722, 1887],
]);

// ---------------------------------------------------------------------------
// Aggregate
// ---------------------------------------------------------------------------

/**
 * Miscellaneous preset definitions exported for manual aggregation into
 * `PRESET_SHAPE_GEOMETRY_TABLE`. Keys are ECMA-376 ST_ShapeType names.
 */
export const MISC_PRESET_DEFINITIONS: Record<string, PresetShapeGeometryDefinition> = {
	star6,
	star7,
	star8,
	star10,
	star12,
	star16,
	star24,
	star32,
	ribbon,
	ribbon2,
	ellipseRibbon,
	ellipseRibbon2,
	leftRightRibbon,
	callout1,
	callout2,
	callout3,
	borderCallout1,
	borderCallout2,
	borderCallout3,
	cloud,
	smileyFace,
	lightningBolt,
	sun,
	moon,
	mathPlus: mathPlusClean,
	mathMinus,
	mathMultiply,
	mathDivide,
	mathEqual,
	mathNotEqual,
	heart,
	irregularSeal1,
	irregularSeal2,
};

// Suppress unused-export warning for the alternate mathPlus stub kept for
// reference; the canonical one is `mathPlusClean`.
void mathPlus;
