/**
 * ECMA-376 ST_ShapeType preset geometry definitions table.
 *
 * Each entry encodes the canonical `presetShapeDefinitions.xml` data shipped by
 * Microsoft as part of the DrawingML reference implementation
 * (ISO/IEC 29500-1 §20.1.10.55 / §20.1.9 series): the default adjustment list
 * (`avLst`), the ordered guide list (`gdLst`), the text rectangle (`rect`), and
 * the path commands (`pathLst`) — all expressed using OOXML guide-formula
 * tokens, ready to be evaluated by `guide-formula-eval`.
 *
 * Naming note: the existing barrel already exports a `PresetShapeDefinition`
 * type (shape-picker metadata) and a `PRESET_SHAPE_DEFINITIONS` constant. To
 * avoid colliding with those public symbols, this module exports its analogues
 * as `PresetShapeGeometryDefinition` / `PRESET_SHAPE_GEOMETRY_TABLE`.
 *
 * # Adding a new preset
 *
 * 1. Open `presetShapeDefinitions.xml` (Microsoft Open Specifications) and
 *    locate the `<presetShapeDefinition name="..." />` block.
 * 2. Copy the `avLst` defaults into `avLst` here (each `a:gd` `name`/`val`).
 * 3. Copy each `a:gd` from `gdLst` into the `gdLst` array verbatim — the
 *    `formula` field is the entire `@_fmla` string (operator first, operands
 *    after) and `args` is the formula split by whitespace minus the operator.
 *    Both are stored to keep the data introspectable; the evaluator uses the
 *    `formula` string directly via `parseFormula`.
 * 4. Copy `<rect>` attributes into the `rect` field as raw token strings
 *    (e.g. `'l'`, `'t'`, `'r'`, `'b'`).
 * 5. Copy each `a:path` into a `pathLst` entry, translating its child commands
 *    into the `commands` discriminated union. All coordinate / radius / angle
 *    arguments are raw token strings — they will be resolved against the guide
 *    context by the evaluator.
 *
 * Only 30 high-impact presets are populated for the first cut. Additional
 * presets are tracked as future work; until they ship, the legacy
 * polygon-based clip-path table in `preset-shape-paths.ts` remains the
 * fallback for unknown names.
 */

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

// Batch shape additions authored by parallel agents — aggregated into
// PRESET_SHAPE_GEOMETRY_TABLE below. Each batch file owns its own shape group
// and is independently testable.
import { ACTION_BUTTON_PRESET_DEFINITIONS } from './preset-shape-definitions-action-buttons';
import { ARROW_CALLOUT_PRESET_DEFINITIONS } from './preset-shape-definitions-arrow-callouts';
import { ARROW_PRESET_DEFINITIONS } from './preset-shape-definitions-arrows';
import { REFINED_ARROW_PRESET_DEFINITIONS } from './preset-shape-definitions-arrows-refined';
import { CHART_MARK_PRESET_DEFINITIONS } from './preset-shape-definitions-chart-marks';
import { CLOUD_CALLOUT_PRESET_DEFINITIONS } from './preset-shape-definitions-cloud-callout';
import { CONNECTORS_BRACKETS_PRESET_DEFINITIONS } from './preset-shape-definitions-connectors-brackets';
import { CURVED_ARROWS_CONNECTORS_PRESET_DEFINITIONS } from './preset-shape-definitions-curved-arrows-connectors';
import { EXACT_CURVED_ARROW_PRESET_DEFINITIONS } from './preset-shape-definitions-curved-arrows-exact';
import { EXACT_ARC_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-arcs';
import { EXACT_ARROW_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-arrows';
import { EXACT_CIRCULAR_ARROW_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-circular';
import { EXACT_BASIC_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-basic';
import { EXACT_MISC_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-misc';
import { EXACT_FUNNEL_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-funnel';
import { EXACT_SCROLL_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-scrolls';
import { EXACT_LEFT_RIGHT_RIBBON_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-left-right-ribbon';
import { EXACT_ELLIPSE_RIBBON_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-ellipse-ribbons';
import { EXACT_RIBBON_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-ribbons';
import { EXACT_MATH_PRESET_DEFINITIONS } from './preset-shape-definitions-exact-math';
import { FLOWCHART_PRESET_DEFINITIONS } from './preset-shape-definitions-flowchart';
import { MISC_PRESET_DEFINITIONS } from './preset-shape-definitions-misc';
import { RECTS_SNIPS_PRESET_DEFINITIONS } from './preset-shape-definitions-rects-snips';
import { SCROLLS_ACCENT_CALLOUTS_PRESET_DEFINITIONS } from './preset-shape-definitions-scrolls-accent-callouts';
import { TABS_DECORATIONS_PRESET_DEFINITIONS } from './preset-shape-definitions-tabs-decorations';
import { FULL_RECT, gd } from './preset-shape-guide';

/**
 * A single command inside a preset path. Coordinates / radii / angles are
 * stored as raw OOXML guide tokens (numeric literal strings or guide names)
 * and resolved at evaluation time.
 */
export type PresetPathCommand =
	| { kind: 'moveTo'; x: string; y: string }
	| { kind: 'lnTo'; x: string; y: string }
	| { kind: 'arcTo'; wR: string; hR: string; stAng: string; swAng: string }
	| { kind: 'quadBezTo'; x1: string; y1: string; x2: string; y2: string }
	| {
			kind: 'cubicBezTo';
			x1: string;
			y1: string;
			x2: string;
			y2: string;
			x3: string;
			y3: string;
	  }
	| { kind: 'close' };

/** A single sub-path, mirroring `<a:path>` in OOXML. */
export interface PresetPath {
	/** Coordinate-space width (`@_w`); defaults to the shape width if absent. */
	w?: number;
	/** Coordinate-space height (`@_h`); defaults to the shape height if absent. */
	h?: number;
	/** `@_fill` attribute (`'none' | 'norm' | 'lighten' | ...`). */
	fill?: string;
	/** `@_stroke` attribute. */
	stroke?: boolean;
	/** `@_extrusionOk` attribute. */
	extrusionOk?: boolean;
	/** Ordered command list. */
	commands: PresetPathCommand[];
}

/** A complete preset geometry (`<presetShapeDefinition>` payload). */
export interface PresetShapeGeometryDefinition {
	/** ECMA-376 ST_ShapeType name, e.g. `"roundRect"`, `"blockArc"`. */
	name: string;
	/** `avLst` defaults, e.g. `{ adj1: 16667 }`. */
	avLst?: Record<string, number>;
	/** `gdLst` formula list (ordered). */
	gdLst?: Array<{ name: string; formula: string; args: string[] }>;
	/** Text-bounds rectangle expressed as guide-formula tokens. */
	rect?: { l: string; t: string; r: string; b: string };
	/** `pathLst` — at least one path. */
	pathLst: PresetPath[];
}

// ---------------------------------------------------------------------------
// Definitions
// ---------------------------------------------------------------------------

const rect: PresetShapeGeometryDefinition = {
	name: 'rect',
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

// roundRect — single-adj rounded rectangle.
// adj1 maps to the corner radius as a fraction of min(w,h)/2 (50000 → full half).
const roundRect: PresetShapeGeometryDefinition = {
	name: 'roundRect',
	avLst: { adj: 16667 },
	gdLst: [
		gd('a', 'pin 0 adj 50000'),
		gd('x1', '*/ ss a 100000'),
		gd('x2', '+- r 0 x1'),
		gd('y2', '+- b 0 x1'),
		// The corner fillet's 45deg touch point insets the text rect from EACH
		// edge by `x1 * (1 - cos45deg)` (COM-measured at 200x100pt: ~4.88pt,
		// i.e. ~2.44% of width, matching the audit's cited figure). Was
		// `FULL_RECT` (no inset at all), so text spilled to the very corners.
		gd('il', '*/ x1 29289 100000'),
		gd('ir', '+- r 0 il'),
		gd('ib', '+- b 0 il'),
	],
	rect: { l: 'il', t: 'il', r: 'ir', b: 'ib' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'x1' },
				{ kind: 'arcTo', wR: 'x1', hR: 'x1', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'arcTo', wR: 'x1', hR: 'x1', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'arcTo', wR: 'x1', hR: 'x1', stAng: '0', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'arcTo', wR: 'x1', hR: 'x1', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'close' },
			],
		},
	],
};

const ellipse: PresetShapeGeometryDefinition = {
	name: 'ellipse',
	gdLst: [
		// The inscribed axis-aligned rectangle touches the ellipse at 45deg, so
		// each edge insets by `wd2/hd2 * (1 - cos45deg)` (COM-measured at
		// 200x100pt: ~14.64% of each dimension, matching the audit's cited
		// `(1 - 1/sqrt(2))/2` figure). Was `FULL_RECT` (no inset at all).
		gd('idx', 'cos wd2 2700000'),
		gd('idy', 'sin hd2 2700000'),
		gd('il', '+- hc 0 idx'),
		gd('ir', '+- hc idx 0'),
		gd('it', '+- vc 0 idy'),
		gd('ib', '+- vc idy 0'),
	],
	rect: { l: 'il', t: 'it', r: 'ir', b: 'ib' },
	pathLst: [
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
	],
};

const triangle: PresetShapeGeometryDefinition = {
	name: 'triangle',
	avLst: { adj: 50000 },
	gdLst: [
		gd('a', 'pin 0 adj 100000'),
		gd('x1', '*/ w a 100000'),
		// The largest axis-aligned rectangle inscribed in a triangle of base `w`
		// and height `h` always has height `h/2` sitting on the base, regardless
		// of where the apex (`x1`) sits: at any candidate top `y0` the available
		// width is `w*y0/h` (derived from the two slanted sides), so area
		// `w*y0/h*(h-y0)` is maximized at `y0 = h/2` for every apex position.
		// Was `FULL_RECT`; COM-measured at 200x100pt (apex centered) confirms
		// `l=w/4, t=h/2, r=3w/4, b=h`.
		gd('g1', '*/ x1 1 2'),
		gd('g2', '+/ x1 r 2'),
	],
	rect: { l: 'g1', t: 'vc', r: 'g2', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

const rtTriangle: PresetShapeGeometryDefinition = {
	name: 'rtTriangle',
	// COM-measured at 200x100pt: l=w/12, t=7h/12, r=7w/12, b=11h/12 (was
	// `FULL_RECT`). Unlike `triangle`, the right-angle corner breaks the
	// left/right symmetry, so the inscribed-rectangle optimum lands on
	// twelfths of each dimension rather than quarters/halves.
	gdLst: [gd('g1', '*/ hd12 7 1'), gd('g2', '*/ wd12 7 1'), gd('g3', '*/ hd12 11 1')],
	rect: { l: 'wd12', t: 'g1', r: 'g2', b: 'g3' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

const parallelogram: PresetShapeGeometryDefinition = {
	name: 'parallelogram',
	avLst: { adj: 25000 },
	gdLst: [
		// The skew is measured against `ss` (the SHORT side), not `w`, and `adj`
		// pins against `maxAdj` rather than a flat 100000 (ECMA-376 20.1.9.venus).
		// Scaling off `w` only agrees with PowerPoint while w <= h; for a wide,
		// short parallelogram it overstates the skew, so a band authored to butt
		// against a neighbouring shape fell short of it and left a wedge of slide
		// background showing through the seam.
		gd('maxAdj', '*/ 100000 w ss'),
		gd('a', 'pin 0 adj maxAdj'),
		gd('x1', '*/ ss a 200000'),
		gd('x2', '+- w 0 x1'),
		gd('x3', '*/ ss a 100000'),
		gd('x4', '+- r 0 x3'),
		gd('x5', '*/ x3 1 2'),
		gd('x6', '+- r 0 x5'),
	],
	rect: { l: 'x5', t: 't', r: 'x6', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'x3', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 't' },
				{ kind: 'lnTo', x: 'x4', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

const trapezoid: PresetShapeGeometryDefinition = {
	name: 'trapezoid',
	avLst: { adj: 25000 },
	// ECMA-376 presetShapeDefinitions.xml: the top inset is `ss * a / 100000`
	// with `a` pinned to `50000 * w / ss`, so the inset is measured on the SHORT
	// side and a wide shape keeps a wide top edge. Scaling the inset by `w`
	// instead turned a stack of wide pyramid tiers (SmartArt Basic Pyramid,
	// adj 95238) into near-triangles.
	gdLst: [
		gd('maxAdj', '*/ 50000 w ss'),
		gd('a', 'pin 0 adj maxAdj'),
		gd('x1', '*/ ss a 200000'),
		gd('x2', '*/ ss a 100000'),
		gd('x3', '+- r 0 x2'),
		gd('x4', '+- r 0 x1'),
		gd('il', '*/ wd3 a maxAdj'),
		gd('it', '*/ hd3 a maxAdj'),
		gd('ir', '+- r 0 il'),
	],
	rect: { l: 'il', t: 'it', r: 'ir', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x3', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

const diamond: PresetShapeGeometryDefinition = {
	name: 'diamond',
	// The optimal inscribed axis-aligned rectangle in a rhombus with vertices at
	// the midpoints of each side is exactly the box's inner quarter-to-3-quarter
	// span (`l=w/4, r=3w/4, t=h/4, b=3h/4`; area is maximized when the rectangle
	// touches all 4 edges symmetrically). The old `r`/`b` reused the CENTER
	// guides (`wd2`/`hd2`) instead of mirroring `il`/`it` off the far edge, so
	// the rect collapsed to a quarter-box (`l..wd2` x `t..hd2`) instead of the
	// full half-box. COM-measured at 200x100pt confirms l=50,t=25,r=150,b=75.
	gdLst: [
		gd('il', '*/ wd2 1 2'),
		gd('it', '*/ hd2 1 2'),
		gd('ir', '+- r 0 il'),
		gd('ib', '+- b 0 it'),
	],
	rect: { l: 'il', t: 'it', r: 'ir', b: 'ib' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'lnTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'lnTo', x: 'hc', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

// Regular n-gon helper — emits a closed polygon centered at (hc,vc) with
// vertices on the bounding ellipse (wd2, hd2). Angle 0 (right) for even sides,
// or -90deg for upward-pointing odd-sided shapes (pentagon, heptagon, etc).
const pentagon: PresetShapeGeometryDefinition = {
	name: 'pentagon',
	avLst: { hf: 105146, vf: 110557 },
	gdLst: [
		gd('swd2', '*/ wd2 hf 100000'),
		gd('shd2', '*/ hd2 vf 100000'),
		// The vertices sit on an ellipse centred `svc` (below `vc` by `vf`), as
		// ECMA-376 writes it: the side pair `sin(18deg) * shd2` above it, the
		// bottom pair `sin(54deg) * shd2` below (on `b`). The old guides put the
		// side pair BELOW `vc` (at 67% of the height where PowerPoint 16 paints
		// 38%), which squashed every pentagon into a house shape.
		gd('svc', '*/ vc vf 100000'),
		gd('dx1', '*/ swd2 95106 100000'),
		gd('dx2', '*/ swd2 58779 100000'),
		gd('dy1', '*/ shd2 30902 100000'),
		gd('dy2', '*/ shd2 80902 100000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc 0 dx2'),
		gd('x3', '+- hc dx2 0'),
		gd('x4', '+- hc dx1 0'),
		gd('y1', '+- svc 0 dy1'),
		gd('y2', '+- svc dy2 0'),
		// The old `ir`/`ib` ("*/ y2 dx1 dy1") evaluates to ~150 at 200x100 (over
		// the box height of 100), so `ib = b - ir` went NEGATIVE - the pentagon's
		// text rect was flipped inside-out. COM-measured at 200x100pt instead:
		// l=x2, r=x3 (the NARROWER pair of vertices, not the wider x1/x4), t
		// lands at `h*(sqrt(5)-2)` (a golden-ratio constant of this regular
		// pentagon's proportions - COM measured t/h == sqrt(5)-2 to 5 decimal
		// places), b stays the full box bottom (the two bottom vertices already
		// sit ON `b`).
		gd('sq5', 'sqrt 5'),
		gd('tOff', '+- sq5 0 2'),
		gd('it', '*/ h tOff 1'),
	],
	rect: { l: 'x2', t: 'it', r: 'x3', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'x4', y: 'y1' },
				{ kind: 'lnTo', x: 'x3', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

const hexagon: PresetShapeGeometryDefinition = {
	name: 'hexagon',
	avLst: { adj: 25000, vf: 115470 },
	// Spec guides (ECMA-376 §20.1.9.18). Two corrections over the earlier port:
	//
	//  - `dy1` is `sin shd2 3600000`, i.e. shd2 scaled by sin(60deg). Using the
	//    raw `shd2` as the half-height made it `hd2 * vf` = 1.1547 * hd2, so the
	//    top and bottom vertices sat ~7.7% of the height OUTSIDE the shape box
	//    and were clipped off at every size.
	//  - `a` pins against `maxAdj` (which scales with the width/`ss` ratio), not
	//    a flat 100000, so a wide hexagon can take its full authored inset.
	//
	// The `q1`..`q8` chain is the spec's own conditional for the text rect; the
	// previous ad-hoc `q1` produced a right edge left of its left edge.
	gdLst: [
		gd('maxAdj', '*/ 50000 w ss'),
		gd('a', 'pin 0 adj maxAdj'),
		gd('shd2', '*/ hd2 vf 100000'),
		gd('x1', '*/ ss a 100000'),
		gd('x2', '+- r 0 x1'),
		gd('dy1', 'sin shd2 3600000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		gd('q1', '*/ maxAdj -1 2'),
		gd('q2', '+- a q1 0'),
		gd('q3', '?: q2 4 2'),
		gd('q4', '?: q2 3 2'),
		gd('q5', '?: q2 q1 0'),
		gd('q6', '+/ a q5 q1'),
		gd('q7', '*/ q6 q4 -1'),
		gd('q8', '+- q3 q7 0'),
		gd('il', '*/ w q8 24'),
		gd('ir', '+- r 0 il'),
	],
	// COM-measured (200x100pt, TextFrame.TextRange.Bound*): the vertical text
	// rect is NOT `y1`/`y2` (those are the vertex y-coordinates, ~0/~h at the
	// default adjustment: they left almost no vertical inset at all). PowerPoint
	// insets top/bottom by `hd8` regardless of the vertex geometry; `il`/`ir`
	// (already correct: they matched measurement exactly) are unaffected.
	rect: { l: 'il', t: 'hd8', r: 'ir', b: '+- b 0 hd8' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

const heptagon: PresetShapeGeometryDefinition = {
	name: 'heptagon',
	avLst: { hf: 102572, vf: 105210 },
	gdLst: [
		gd('swd2', '*/ wd2 hf 100000'),
		gd('shd2', '*/ hd2 vf 100000'),
		gd('svc', '*/ vc vf 100000'),
		gd('dx1', '*/ swd2 97493 100000'),
		gd('dx2', '*/ swd2 78183 100000'),
		gd('dx3', '*/ swd2 43388 100000'),
		gd('dy1', '*/ shd2 62349 100000'),
		gd('dy2', '*/ shd2 22252 100000'),
		gd('dy3', '*/ shd2 90097 100000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc 0 dx2'),
		gd('x3', '+- hc 0 dx3'),
		gd('x4', '+- hc dx3 0'),
		gd('x5', '+- hc dx2 0'),
		gd('x6', '+- hc dx1 0'),
		gd('y1', '+- svc 0 dy1'),
		gd('y2', '+- svc dy2 0'),
		gd('y3', '+- svc dy3 0'),
	],
	rect: { l: 'x1', t: 'y1', r: 'x6', b: 'y3' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'x5', y: 'y1' },
				{ kind: 'lnTo', x: 'x6', y: 'y2' },
				{ kind: 'lnTo', x: 'x4', y: 'y3' },
				{ kind: 'lnTo', x: 'x3', y: 'y3' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'close' },
			],
		},
	],
};

const octagon: PresetShapeGeometryDefinition = {
	name: 'octagon',
	avLst: { adj: 29289 },
	gdLst: [
		gd('a', 'pin 0 adj 50000'),
		gd('x1', '*/ ss a 100000'),
		gd('x2', '+- r 0 x1'),
		gd('y2', '+- b 0 x1'),
		gd('il', '*/ x1 1 2'),
		gd('it', '*/ x1 1 2'),
		gd('ir', '+- r 0 il'),
		gd('ib', '+- b 0 it'),
	],
	rect: { l: 'il', t: 'it', r: 'ir', b: 'ib' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'x1' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'x1' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

const decagon: PresetShapeGeometryDefinition = {
	name: 'decagon',
	avLst: { vf: 105146 },
	// Regular decagon with vertices at 0, 36, 72 ... degrees (points on the left
	// and right edges, flat top and bottom). `vf` stretches the vertical radius
	// so the flat edges land on the box.
	gdLst: [
		gd('shd2', '*/ hd2 vf 100000'),
		gd('dx1', '*/ wd2 80902 100000'),
		gd('dx2', '*/ wd2 30902 100000'),
		gd('dy1', '*/ shd2 95106 100000'),
		gd('dy2', '*/ shd2 58779 100000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc 0 dx2'),
		gd('x3', '+- hc dx2 0'),
		gd('x4', '+- hc dx1 0'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc 0 dy2'),
		gd('y3', '+- vc dy2 0'),
		gd('y4', '+- vc dy1 0'),
	],
	rect: { l: 'x1', t: 'y1', r: 'x4', b: 'y4' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x3', y: 'y1' },
				{ kind: 'lnTo', x: 'x4', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'lnTo', x: 'x4', y: 'y3' },
				{ kind: 'lnTo', x: 'x3', y: 'y4' },
				{ kind: 'lnTo', x: 'x2', y: 'y4' },
				{ kind: 'lnTo', x: 'x1', y: 'y3' },
				{ kind: 'close' },
			],
		},
	],
};

const dodecagon: PresetShapeGeometryDefinition = {
	name: 'dodecagon',
	gdLst: [
		gd('dx1', '*/ wd2 86603 100000'),
		gd('dx2', '*/ wd2 50000 100000'),
		gd('dy1', '*/ hd2 86603 100000'),
		gd('dy2', '*/ hd2 50000 100000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc 0 dx2'),
		gd('x3', '+- hc dx2 0'),
		gd('x4', '+- hc dx1 0'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc 0 dy2'),
		gd('y3', '+- vc dy2 0'),
		gd('y4', '+- vc dy1 0'),
	],
	rect: { l: 'x1', t: 'y1', r: 'x4', b: 'y4' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x3', y: 't' },
				{ kind: 'lnTo', x: 'x4', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'y3' },
				{ kind: 'lnTo', x: 'x4', y: 'y4' },
				{ kind: 'lnTo', x: 'x3', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 'y4' },
				{ kind: 'lnTo', x: 'l', y: 'y3' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

// pie / pieWedge / chord / arc / donut / noSmoking / blockArc share the same
// circular-cut machinery: stAng / endAng pairs into wd2,hd2 ellipses. A sweep
// that crosses 0 degrees (endAng < stAng) wraps by a full turn. A guide formula
// is one operator over plain operands, so the wrap needs its own guide: written
// inline as `?: swAng swAng +- 21600000 swAng 0`, the third operand was the
// bare token `+-`, which resolves to 0, and every wrapping arc drew nothing.
const pie: PresetShapeGeometryDefinition = {
	name: 'pie',
	avLst: { adj1: 0, adj2: 16200000 },
	gdLst: [
		gd('stAng', 'pin 0 adj1 21599999'),
		gd('endAng', 'pin 0 adj2 21599999'),
		gd('swAng', '+- endAng 0 stAng'),
		gd('swAngWrap', '+- swAng 21600000 0'),
		gd('swAng2', '?: swAng swAng swAngWrap'),
		gd('stx', 'cos wd2 stAng'),
		gd('sty', 'sin hd2 stAng'),
		gd('x1', '+- hc stx 0'),
		gd('y1', '+- vc sty 0'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'hc', y: 'vc' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'stAng', swAng: 'swAng2' },
				{ kind: 'close' },
			],
		},
	],
};

const pieWedge: PresetShapeGeometryDefinition = {
	name: 'pieWedge',
	gdLst: [
		gd('g1', 'cos wd2 13500000'),
		gd('g2', 'sin hd2 13500000'),
		gd('x1', '+- hc g1 0'),
		gd('y1', '+- vc g2 0'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '0', swAng: 'cd4' },
				{ kind: 'close' },
			],
		},
	],
};

const chord: PresetShapeGeometryDefinition = {
	name: 'chord',
	avLst: { adj1: 2700000, adj2: 13500000 },
	gdLst: [
		gd('stAng', 'pin 0 adj1 21599999'),
		gd('endAng', 'pin 0 adj2 21599999'),
		gd('swAng', '+- endAng 0 stAng'),
		gd('swAngWrap', '+- swAng 21600000 0'),
		gd('swAng2', '?: swAng swAng swAngWrap'),
		gd('stx', 'cos wd2 stAng'),
		gd('sty', 'sin hd2 stAng'),
		gd('x1', '+- hc stx 0'),
		gd('y1', '+- vc sty 0'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'stAng', swAng: 'swAng2' },
				{ kind: 'close' },
			],
		},
	],
};

const arc: PresetShapeGeometryDefinition = {
	name: 'arc',
	avLst: { adj1: 16200000, adj2: 0 },
	gdLst: [
		gd('stAng', 'pin 0 adj1 21599999'),
		gd('endAng', 'pin 0 adj2 21599999'),
		gd('swAng', '+- endAng 0 stAng'),
		gd('swAngWrap', '+- swAng 21600000 0'),
		gd('swAng2', '?: swAng swAng swAngWrap'),
		gd('stx', 'cos wd2 stAng'),
		gd('sty', 'sin hd2 stAng'),
		gd('x1', '+- hc stx 0'),
		gd('y1', '+- vc sty 0'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			stroke: true,
			fill: 'none',
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'stAng', swAng: 'swAng2' },
			],
		},
	],
};

const donut: PresetShapeGeometryDefinition = {
	name: 'donut',
	avLst: { adj: 25000 },
	gdLst: [
		gd('a', 'pin 0 adj 50000'),
		gd('dr', '*/ ss a 100000'),
		gd('iwd2', '+- wd2 0 dr'),
		gd('ihd2', '+- hd2 0 dr'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'close' },
				{ kind: 'moveTo', x: 'dr', y: 'vc' },
				{ kind: 'arcTo', wR: 'iwd2', hR: 'ihd2', stAng: 'cd2', swAng: '-5400000' },
				{ kind: 'arcTo', wR: 'iwd2', hR: 'ihd2', stAng: 'cd4', swAng: '-5400000' },
				{ kind: 'arcTo', wR: 'iwd2', hR: 'ihd2', stAng: '0', swAng: '-5400000' },
				{ kind: 'arcTo', wR: 'iwd2', hR: 'ihd2', stAng: '3cd4', swAng: '-5400000' },
				{ kind: 'close' },
			],
		},
	],
};

const noSmoking: PresetShapeGeometryDefinition = {
	name: 'noSmoking',
	avLst: { adj: 18750 },
	gdLst: [
		gd('a', 'pin 0 adj 50000'),
		gd('dr', '*/ ss a 100000'),
		gd('iwd2', '+- wd2 0 dr'),
		gd('ihd2', '+- hd2 0 dr'),
		gd('ang', 'at2 iwd2 ihd2'),
		gd('ca', 'cos iwd2 ang'),
		gd('sa', 'sin ihd2 ang'),
		gd('x1', '+- hc 0 ca'),
		gd('x2', '+- hc ca 0'),
		gd('y1', '+- vc 0 sa'),
		gd('y2', '+- vc sa 0'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: '0', swAng: 'cd4' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'close' },
				{ kind: 'moveTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'close' },
			],
		},
	],
};

// blockArc — adj1 = start angle (60000ths), adj2 = end angle, adj3 = thickness
// (1/100000 of ss). Default: 10800000 / 0 / 25000 → top half-ring.
const blockArc: PresetShapeGeometryDefinition = {
	name: 'blockArc',
	avLst: { adj1: 10800000, adj2: 0, adj3: 25000 },
	gdLst: [
		gd('stAng', 'pin 0 adj1 21599999'),
		gd('endAng', 'pin 0 adj2 21599999'),
		gd('thh', 'pin 0 adj3 50000'),
		gd('th', '*/ ss thh 100000'),
		gd('thw', '*/ wd2 thh 100000'),
		gd('thh2', '*/ hd2 thh 100000'),
		gd('iwd2', '+- wd2 0 thw'),
		gd('ihd2', '+- hd2 0 thh2'),
		gd('swAng', '+- endAng 0 stAng'),
		gd('swAngWrap', '+- swAng 21600000 0'),
		gd('swAng2', '?: swAng swAng swAngWrap'),
		gd('mswAng', '+- 0 0 swAng2'),
		gd('stx', 'cos wd2 stAng'),
		gd('sty', 'sin hd2 stAng'),
		gd('x1', '+- hc stx 0'),
		gd('y1', '+- vc sty 0'),
		gd('istx', 'cos iwd2 endAng'),
		gd('isty', 'sin ihd2 endAng'),
		gd('ix1', '+- hc istx 0'),
		gd('iy1', '+- vc isty 0'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'stAng', swAng: 'swAng2' },
				{ kind: 'lnTo', x: 'ix1', y: 'iy1' },
				{ kind: 'arcTo', wR: 'iwd2', hR: 'ihd2', stAng: 'endAng', swAng: 'mswAng' },
				{ kind: 'close' },
			],
		},
	],
};

// Arrow shapes: adj1 = shaft thickness %, adj2 = head length %.
//
// The head length is measured against `ss` (the SHORT side), never `w`/`h`:
// ISO/IEC 29500-1 §20.1.9 defines `dx1` as `*/ ss a2 100000`, which is what
// keeps a long, thin arrow's head in proportion to its shaft instead of letting
// it swallow half the shape. `adj2` is pinned to `maxAdj2 = 100000 * w / ss`
// (`h / ss` for the vertical arrows) so the head can still be dragged out to the
// full length of the shape, but no further.
const rightArrow: PresetShapeGeometryDefinition = {
	name: 'rightArrow',
	avLst: { adj1: 50000, adj2: 50000 },
	gdLst: [
		gd('maxAdj2', '*/ 100000 w ss'),
		gd('a1', 'pin 0 adj1 100000'),
		gd('a2', 'pin 0 adj2 maxAdj2'),
		gd('dx1', '*/ ss a2 100000'),
		gd('x1', '+- r 0 dx1'),
		gd('dy1', '*/ h a1 200000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		gd('dx2', '*/ y1 dx1 hd2'),
		gd('x2', '+- x1 dx2 0'),
	],
	rect: { l: 'l', t: 'y1', r: 'x2', b: 'y2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

const leftArrow: PresetShapeGeometryDefinition = {
	name: 'leftArrow',
	avLst: { adj1: 50000, adj2: 50000 },
	gdLst: [
		gd('maxAdj2', '*/ 100000 w ss'),
		gd('a1', 'pin 0 adj1 100000'),
		gd('a2', 'pin 0 adj2 maxAdj2'),
		gd('dx2', '*/ ss a2 100000'),
		gd('x2', '+- l dx2 0'),
		gd('dy1', '*/ h a1 200000'),
		gd('y1', '+- vc 0 dy1'),
		gd('y2', '+- vc dy1 0'),
		gd('dx1', '*/ y1 dx2 hd2'),
		gd('x1', '+- dx2 0 dx1'),
	],
	rect: { l: 'x1', t: 'y1', r: 'r', b: 'y2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

const upArrow: PresetShapeGeometryDefinition = {
	name: 'upArrow',
	avLst: { adj1: 50000, adj2: 50000 },
	gdLst: [
		gd('maxAdj2', '*/ 100000 h ss'),
		gd('a1', 'pin 0 adj1 100000'),
		gd('a2', 'pin 0 adj2 maxAdj2'),
		gd('dy2', '*/ ss a2 100000'),
		gd('y2', '+- t dy2 0'),
		gd('dx1', '*/ w a1 200000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc dx1 0'),
		gd('dy1', '*/ x1 dy2 wd2'),
		gd('y1', '+- y2 0 dy1'),
	],
	rect: { l: 'x1', t: 'y1', r: 'x2', b: 'b' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'x1', y: 'y2' },
				{ kind: 'close' },
			],
		},
	],
};

const downArrow: PresetShapeGeometryDefinition = {
	name: 'downArrow',
	avLst: { adj1: 50000, adj2: 50000 },
	gdLst: [
		gd('maxAdj2', '*/ 100000 h ss'),
		gd('a1', 'pin 0 adj1 100000'),
		gd('a2', 'pin 0 adj2 maxAdj2'),
		gd('dy1', '*/ ss a2 100000'),
		gd('y1', '+- b 0 dy1'),
		gd('dx1', '*/ w a1 200000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc dx1 0'),
		gd('dy2', '*/ x1 dy1 wd2'),
		gd('y2', '+- b 0 dy2'),
	],
	rect: { l: 'x1', t: 't', r: 'x2', b: 'y2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'x2', y: 'y1' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'hc', y: 'b' },
				{ kind: 'close' },
			],
		},
	],
};

// Wedge callouts: adj1 / adj2 place the pointer tip, in 1/100000 of (w,h), from the centre. The
// pointer leaves the side the tip is nearest to (ECMA-376 presetShapeDefinitions).
const wedgePointerGuides = [
	gd('dxPos', '*/ w adj1 100000'),
	gd('dyPos', '*/ h adj2 100000'),
	gd('xPos', '+- hc dxPos 0'),
	gd('yPos', '+- vc dyPos 0'),
	gd('dx', '+- xPos 0 hc'),
	gd('dy', '+- yPos 0 vc'),
	gd('dq', '*/ dxPos h w'),
	gd('ady', 'abs dy'),
	gd('adq', 'abs dq'),
	gd('dz', '+- ady 0 adq'),
	gd('xg1', '?: dxPos 7 2'),
	gd('xg2', '?: dxPos 10 5'),
	gd('x1', '*/ w xg1 12'),
	gd('x2', '*/ w xg2 12'),
	gd('yg1', '?: dyPos 7 2'),
	gd('yg2', '?: dyPos 10 5'),
	gd('y1', '*/ h yg1 12'),
	gd('y2', '*/ h yg2 12'),
	gd('t1', '?: dxPos l xPos'),
	gd('xl', '?: dz l t1'),
	gd('t2', '?: dyPos x1 xPos'),
	gd('xt', '?: dz t2 x1'),
	gd('t3', '?: dxPos xPos r'),
	gd('xr', '?: dz r t3'),
	gd('t4', '?: dyPos xPos x1'),
	gd('xb', '?: dz t4 x1'),
	gd('t5', '?: dxPos y1 yPos'),
	gd('yl', '?: dz y1 t5'),
	gd('t6', '?: dyPos t yPos'),
	gd('yt', '?: dz t6 t'),
	gd('t7', '?: dxPos yPos y1'),
	gd('yr', '?: dz y1 t7'),
	gd('t8', '?: dyPos yPos b'),
	gd('yb', '?: dz t8 b'),
];

const wedgeRectCallout: PresetShapeGeometryDefinition = {
	name: 'wedgeRectCallout',
	avLst: { adj1: -20833, adj2: 62500 },
	gdLst: wedgePointerGuides,
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 't' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'xt', y: 'yt' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 't' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'xr', y: 'yr' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'b' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'xb', y: 'yb' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 'b' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'xl', y: 'yl' },
				{ kind: 'lnTo', x: 'l', y: 'y1' },
				{ kind: 'close' },
			],
		},
	],
};

const wedgeRoundRectCallout: PresetShapeGeometryDefinition = {
	name: 'wedgeRoundRectCallout',
	avLst: { adj1: -20833, adj2: 62500, adj3: 16667 },
	gdLst: [
		...wedgePointerGuides,
		gd('a3', 'pin 0 adj3 50000'),
		gd('rad', '*/ ss a3 100000'),
		gd('xc1', '+- l rad 0'),
		gd('xc2', '+- r 0 rad'),
		gd('yc1', '+- t rad 0'),
		gd('yc2', '+- b 0 rad'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'yc1' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: 'cd2', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'x1', y: 't' },
				{ kind: 'lnTo', x: 'xt', y: 'yt' },
				{ kind: 'lnTo', x: 'x2', y: 't' },
				{ kind: 'lnTo', x: 'xc2', y: 't' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: '3cd4', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'r', y: 'y1' },
				{ kind: 'lnTo', x: 'xr', y: 'yr' },
				{ kind: 'lnTo', x: 'r', y: 'y2' },
				{ kind: 'lnTo', x: 'r', y: 'yc2' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: '0', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'x2', y: 'b' },
				{ kind: 'lnTo', x: 'xb', y: 'yb' },
				{ kind: 'lnTo', x: 'x1', y: 'b' },
				{ kind: 'lnTo', x: 'xc1', y: 'b' },
				{ kind: 'arcTo', wR: 'rad', hR: 'rad', stAng: 'cd4', swAng: 'cd4' },
				{ kind: 'lnTo', x: 'l', y: 'y2' },
				{ kind: 'lnTo', x: 'xl', y: 'yl' },
				{ kind: 'lnTo', x: 'l', y: 'y1' },
				{ kind: 'close' },
			],
		},
	],
};

const wedgeEllipseCallout: PresetShapeGeometryDefinition = {
	name: 'wedgeEllipseCallout',
	avLst: { adj1: -20833, adj2: 62500 },
	gdLst: [
		gd('dxPos', '*/ w adj1 100000'),
		gd('dyPos', '*/ h adj2 100000'),
		gd('xPos', '+- hc dxPos 0'),
		gd('yPos', '+- vc dyPos 0'),
		gd('sdx', '*/ dxPos hd2 wd2'),
		gd('sdy', '*/ dyPos wd2 hd2'),
		gd('pang', 'at2 sdx sdy'),
		gd('stAng', '+- pang 660000 0'),
		gd('enAng', '+- pang 0 660000'),
		gd('dx1', 'cos wd2 stAng'),
		gd('dy1', 'sin hd2 stAng'),
		gd('x1', '+- hc dx1 0'),
		gd('y1', '+- vc dy1 0'),
		gd('dx2', 'cos wd2 enAng'),
		gd('dy2', 'sin hd2 enAng'),
		gd('x2', '+- hc dx2 0'),
		gd('y2', '+- vc dy2 0'),
		// The arc runs the long way round, from the first pointer edge to the second.
		gd('swAng', '+- 21600000 0 1320000'),
	],
	rect: FULL_RECT,
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'arcTo', wR: 'wd2', hR: 'hd2', stAng: 'stAng', swAng: 'swAng' },
				{ kind: 'lnTo', x: 'xPos', y: 'yPos' },
				{ kind: 'close' },
			],
		},
	],
};

// 4-point and 5-point stars. Outer vertices sit on the ellipse (wd2, hd2), inner
// ones on the same-shaped ellipse scaled by `adj / 50000`, half a step round.
const star4: PresetShapeGeometryDefinition = {
	name: 'star4',
	avLst: { adj: 12500 },
	gdLst: [
		gd('a', 'pin 0 adj 50000'),
		gd('iwd2', '*/ wd2 a 50000'),
		gd('ihd2', '*/ hd2 a 50000'),
		gd('sdx', 'cos iwd2 2700000'),
		gd('sdy', 'sin ihd2 2700000'),
		gd('sx1', '+- hc 0 sdx'),
		gd('sx2', '+- hc sdx 0'),
		gd('sy1', '+- vc 0 sdy'),
		gd('sy2', '+- vc sdy 0'),
	],
	rect: { l: 'sx1', t: 'sy1', r: 'sx2', b: 'sy2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'l', y: 'vc' },
				{ kind: 'lnTo', x: 'sx1', y: 'sy1' },
				{ kind: 'lnTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'sx2', y: 'sy1' },
				{ kind: 'lnTo', x: 'r', y: 'vc' },
				{ kind: 'lnTo', x: 'sx2', y: 'sy2' },
				{ kind: 'lnTo', x: 'hc', y: 'b' },
				{ kind: 'lnTo', x: 'sx1', y: 'sy2' },
				{ kind: 'close' },
			],
		},
	],
};

const star5: PresetShapeGeometryDefinition = {
	name: 'star5',
	avLst: { adj: 19098, hf: 105146, vf: 110557 },
	gdLst: [
		gd('a', 'pin 0 adj 50000'),
		gd('swd2', '*/ wd2 hf 100000'),
		gd('shd2', '*/ hd2 vf 100000'),
		gd('svc', '*/ vc vf 100000'),
		gd('dx1', 'cos swd2 1080000'),
		gd('dx2', 'cos swd2 18360000'),
		gd('dy1', 'sin shd2 1080000'),
		gd('dy2', 'sin shd2 18360000'),
		gd('x1', '+- hc 0 dx1'),
		gd('x2', '+- hc 0 dx2'),
		gd('x3', '+- hc dx2 0'),
		gd('x4', '+- hc dx1 0'),
		gd('y1', '+- svc 0 dy1'),
		gd('y2', '+- svc 0 dy2'),
		gd('iwd2', '*/ swd2 a 50000'),
		gd('ihd2', '*/ shd2 a 50000'),
		gd('sdx1', 'cos iwd2 20520000'),
		gd('sdx2', 'cos iwd2 3240000'),
		gd('sdy1', 'sin ihd2 3240000'),
		gd('sdy2', 'sin ihd2 20520000'),
		gd('sx1', '+- hc 0 sdx1'),
		gd('sx2', '+- hc 0 sdx2'),
		gd('sx3', '+- hc sdx2 0'),
		gd('sx4', '+- hc sdx1 0'),
		gd('sy1', '+- svc 0 sdy1'),
		gd('sy2', '+- svc 0 sdy2'),
		gd('sy3', '+- svc ihd2 0'),
	],
	rect: { l: 'sx1', t: 'sy1', r: 'sx4', b: 'sy2' },
	pathLst: [
		{
			commands: [
				{ kind: 'moveTo', x: 'x1', y: 'y1' },
				{ kind: 'lnTo', x: 'sx2', y: 'sy1' },
				{ kind: 'lnTo', x: 'hc', y: 't' },
				{ kind: 'lnTo', x: 'sx3', y: 'sy1' },
				{ kind: 'lnTo', x: 'x4', y: 'y1' },
				{ kind: 'lnTo', x: 'sx4', y: 'sy2' },
				{ kind: 'lnTo', x: 'x3', y: 'y2' },
				{ kind: 'lnTo', x: 'hc', y: 'sy3' },
				{ kind: 'lnTo', x: 'x2', y: 'y2' },
				{ kind: 'lnTo', x: 'sx1', y: 'sy2' },
				{ kind: 'close' },
			],
		},
	],
};

// ---------------------------------------------------------------------------
// Table
// ---------------------------------------------------------------------------

/**
 * Master table of populated preset geometries. Keyed by ECMA-376 ST_ShapeType
 * name (camelCase). Lookups are case-sensitive; callers should normalise
 * unknown casings (e.g. `'roundrect'` → `'roundRect'`) before consulting it.
 *
 * Inline definitions for ~30 shapes live above. Additional batches authored
 * by parallel agents are imported from sibling files and spread last so they
 * cannot accidentally shadow the inline canonical shapes.
 */
export const PRESET_SHAPE_GEOMETRY_TABLE: Record<string, PresetShapeGeometryDefinition> = {
	rect,
	roundRect,
	ellipse,
	triangle,
	rtTriangle,
	parallelogram,
	trapezoid,
	diamond,
	pentagon,
	hexagon,
	heptagon,
	octagon,
	decagon,
	dodecagon,
	pie,
	pieWedge,
	chord,
	arc,
	donut,
	noSmoking,
	blockArc,
	rightArrow,
	leftArrow,
	upArrow,
	downArrow,
	wedgeRectCallout,
	wedgeRoundRectCallout,
	wedgeEllipseCallout,
	star4,
	star5,
	...ARROW_PRESET_DEFINITIONS,
	...FLOWCHART_PRESET_DEFINITIONS,
	...MISC_PRESET_DEFINITIONS,
	...ARROW_CALLOUT_PRESET_DEFINITIONS,
	...CURVED_ARROWS_CONNECTORS_PRESET_DEFINITIONS,
	...CONNECTORS_BRACKETS_PRESET_DEFINITIONS,
	...RECTS_SNIPS_PRESET_DEFINITIONS,
	...TABS_DECORATIONS_PRESET_DEFINITIONS,
	...SCROLLS_ACCENT_CALLOUTS_PRESET_DEFINITIONS,
	...ACTION_BUTTON_PRESET_DEFINITIONS,
	// The last six ST_ShapeType names to be transcribed: `chartX` / `chartStar`
	// / `chartPlus` here, `cloudCallout` below, and `flowChartInputOutput` /
	// `flowChartOfflineStorage` inside FLOWCHART_PRESET_DEFINITIONS. Together
	// they take spec coverage to 187/187.
	...CHART_MARK_PRESET_DEFINITIONS,
	...CLOUD_CALLOUT_PRESET_DEFINITIONS,
	// Refined arrows MUST come last so its full-spec versions override the
	// simplified entries from ARROW_PRESET_DEFINITIONS.
	...REFINED_ARROW_PRESET_DEFINITIONS,
	// Spec-exact curved arrows override BOTH the simplified connector-batch
	// entries and the refined curvedRightArrow approximation.
	...EXACT_CURVED_ARROW_PRESET_DEFINITIONS,
	// Spec-exact math operators override the hand-written misc entries.
	...EXACT_MATH_PRESET_DEFINITIONS,
	...EXACT_BASIC_PRESET_DEFINITIONS,
	...EXACT_ARROW_PRESET_DEFINITIONS,
	...EXACT_ARC_PRESET_DEFINITIONS,
	...EXACT_CIRCULAR_ARROW_PRESET_DEFINITIONS,
	...EXACT_RIBBON_PRESET_DEFINITIONS,
	...EXACT_FUNNEL_PRESET_DEFINITIONS,
	...EXACT_SCROLL_PRESET_DEFINITIONS,
	...EXACT_LEFT_RIGHT_RIBBON_PRESET_DEFINITIONS,
	...EXACT_ELLIPSE_RIBBON_PRESET_DEFINITIONS,
	...EXACT_MISC_PRESET_DEFINITIONS,
};
