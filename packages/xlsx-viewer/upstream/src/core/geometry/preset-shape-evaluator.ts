/**
 * Spec-correct ECMA-376 preset shape evaluator.
 *
 * Looks up a `PresetShapeGeometryDefinition` from the table, evaluates every
 * `gdLst` formula against a built-in variable context (seeded with width /
 * height + the standard implicit guides) and the parsed `shapeAdjustments`,
 * then walks the `pathLst` and emits an SVG path data string. Path commands
 * use the same arc conversion as `custom-geometry.ts` (`ooxmlArcToSvg`) so the
 * output is byte-compatible with the existing custom-geometry pipeline.
 */

import { compileGuides, evaluateCompiledGuides } from './guide-formula-api';
import type { CompiledGuide } from './guide-formula-eval';
import { evaluateFormula, parseFormula, resolveOperand } from './guide-formula-eval';
import { ooxmlArcToSvg } from './ooxml-arc';
import type { PresetShapeGeometryDefinition } from './preset-shape-definitions-table';
import { PRESET_SHAPE_GEOMETRY_TABLE } from './preset-shape-definitions-table';
import { getPresetTextRect } from './preset-text-rect-table';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/**
 * One evaluated sub-path of a preset shape: its own SVG `d` string plus the
 * `@fill`/`@stroke` flags declared on the `<a:path>`. Lets a renderer honour
 * open, stroke-only presets (e.g. `arc`) instead of flood-filling them.
 */
export interface PresetSubpathResult {
	/** SVG path data for this single sub-path. */
	d: string;
	/** `<a:path>/@fill` (`'none' | 'norm' | ...`); `undefined` means default. */
	fill?: string | undefined;
	/** `<a:path>/@stroke`; `undefined`/`true` means stroked, `false` unstroked. */
	stroke?: boolean | undefined;
}

/**
 * Result of evaluating a preset shape: the merged SVG path data and an
 * optional text rectangle (in the shape's coordinate space, i.e. pixels).
 */
export interface PresetShapeEvaluationResult {
	svgPath: string;
	textRect?: { l: number; t: number; r: number; b: number } | undefined;
	/**
	 * Per-sub-path geometry with fill/stroke flags. `svgPath` is these `d`
	 * strings concatenated; this array additionally preserves the paint intent.
	 */
	paths: PresetSubpathResult[];
	/**
	 * `true` when *every* sub-path declares `fill="none"` (an open, stroke-only
	 * geometry such as `arc`). Renderers should suppress the shape fill in this
	 * case rather than painting a filled wedge.
	 */
	fillNone: boolean;
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

const compiledPresetGuides = new WeakMap<PresetShapeGeometryDefinition, readonly CompiledGuide[]>();
const EMPTY_COMPILED_GUIDES: readonly CompiledGuide[] = [];
let lowercasePresetMap: Map<string, PresetShapeGeometryDefinition> | undefined;

const MAX_PRESET_EVAL_CACHE = 1024;
const presetEvalCache = new Map<string, PresetShapeEvaluationResult>();

function presetCacheKey(
	name: string,
	w: number,
	h: number,
	adjustments?: Record<string, number>,
): string {
	if (!adjustments) return `${name}\0${w}\0${h}`;
	const keys = Object.keys(adjustments);
	if (keys.length === 0) return `${name}\0${w}\0${h}`;
	if (keys.length === 1) {
		const k = keys[0]!;
		const v = adjustments[k];
		return v !== undefined && Number.isFinite(v)
			? `${name}\0${w}\0${h}\0${k}=${v}`
			: `${name}\0${w}\0${h}`;
	}
	keys.sort();
	let out = `${name}\0${w}\0${h}`;
	for (let i = 0; i < keys.length; i++) {
		const k = keys[i]!;
		const v = adjustments[k];
		if (v !== undefined && Number.isFinite(v)) out += `\0${k}=${v}`;
	}
	return out;
}

function cloneEvalResult(cached: PresetShapeEvaluationResult): PresetShapeEvaluationResult {
	const paths: PresetSubpathResult[] = new Array(cached.paths.length);
	for (let i = 0; i < cached.paths.length; i++) {
		const p = cached.paths[i]!;
		paths[i] = { d: p.d, fill: p.fill, stroke: p.stroke };
	}
	return {
		svgPath: cached.svgPath,
		textRect: cached.textRect ? { ...cached.textRect } : undefined,
		paths,
		fillNone: cached.fillNone,
	};
}

function getCompiledPresetGuides(def: PresetShapeGeometryDefinition): readonly CompiledGuide[] {
	if (!def.gdLst || def.gdLst.length === 0) return EMPTY_COMPILED_GUIDES;
	let cached = compiledPresetGuides.get(def);
	if (!cached) {
		cached = compileGuides(def.gdLst);
		compiledPresetGuides.set(def, cached);
	}
	return cached;
}

/**
 * Resolve a single guide token (numeric literal or guide name).
 */
function resolveToken(token: string, vars: Map<string, number>): number {
	if (token === '') {
		return 0;
	}
	const fast = vars.get(token);
	if (fast !== undefined) {
		return fast;
	}
	const trimmed =
		token.charCodeAt(0) <= 32 || token.charCodeAt(token.length - 1) <= 32 ? token.trim() : token;
	if (trimmed === '') {
		return 0;
	}
	return resolveOperand(trimmed, vars);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Look up a preset shape definition. Performs a case-sensitive lookup first,
 * then falls back to a small lower-case index so `roundrect` (a common typo
 * casing) still resolves to `roundRect`.
 */
export function lookupPresetShape(name: string): PresetShapeGeometryDefinition | undefined {
	if (!name) {
		return undefined;
	}
	const direct = PRESET_SHAPE_GEOMETRY_TABLE[name];
	if (direct && Object.hasOwn(PRESET_SHAPE_GEOMETRY_TABLE, name)) {
		return direct;
	}
	if (!lowercasePresetMap) {
		lowercasePresetMap = new Map();
		for (const key of Object.keys(PRESET_SHAPE_GEOMETRY_TABLE)) {
			const def = PRESET_SHAPE_GEOMETRY_TABLE[key];
			if (def) lowercasePresetMap.set(key.toLowerCase(), def);
		}
	}
	return lowercasePresetMap.get(name.toLowerCase());
}

/**
 * Evaluate an ECMA-376 preset geometry against the given dimensions and
 * (optional) adjustment overrides. Returns `undefined` when the shape is not
 * present in the populated table so callers can fall back to the legacy
 * polygon-based clip-path data.
 *
 * Behaviour:
 *  1. Resolve the definition from `PRESET_SHAPE_GEOMETRY_TABLE`.
 *  2. Build an adjustment map from `def.avLst` overlaid with `adjustments`.
 *  3. Evaluate `def.gdLst` in order (each guide may reference earlier guides
 *     and any built-in / adjustment variable).
 *  4. Walk every path in `def.pathLst`, converting each command into SVG
 *     path data. Multiple paths are concatenated separated by spaces; every
 *     `arcTo` is routed through `ooxmlArcToSvg` for byte-identical output
 *     with `custom-geometry.ts`.
 *  5. Resolve the optional `rect` reference into pixel coordinates.
 */
export function evaluatePresetShape(
	name: string,
	width: number,
	height: number,
	adjustments?: Record<string, number>,
): PresetShapeEvaluationResult | undefined {
	const def = lookupPresetShape(name);
	if (!def) {
		return undefined;
	}

	// Defensive: clamp size to non-negative finite numbers. Zero-size shapes
	// must not crash; they emit a degenerate but valid path string.
	const w = Number.isFinite(width) && width > 0 ? width : 0;
	const h = Number.isFinite(height) && height > 0 ? height : 0;

	const cacheKey = presetCacheKey(name, w, h, adjustments);
	const cached = presetEvalCache.get(cacheKey);
	if (cached) {
		return cloneEvalResult(cached);
	}

	const vars = evaluateCompiledGuides(
		getCompiledPresetGuides(def),
		{ w, h },
		def.avLst,
		adjustments,
	);

	const paths: PresetSubpathResult[] = [];
	for (const path of def.pathLst) {
		const parts: string[] = [];
		// `<a:path w="…" h="…">` declares a coordinate space the commands are
		// authored in, which the renderer must map onto the shape box. Presets
		// traced from the legacy 21600x21600 drawing grid (`lightningBolt`, both
		// `irregularSeal`s) carry it, and ignoring it emitted raw 21600-unit
		// coordinates into a shape a couple of hundred pixels wide: the geometry
		// landed ~216x outside its own box, so the shape rendered as nothing at
		// all. Absent (the common case) the path is already in shape units and
		// both scales stay exactly 1, leaving every other preset byte-identical.
		const spaceW = typeof path.w === 'number' && path.w > 0 ? path.w : undefined;
		const spaceH = typeof path.h === 'number' && path.h > 0 ? path.h : undefined;
		const inPathSpace = spaceW !== undefined || spaceH !== undefined;
		const scaleX = spaceW === undefined ? 1 : w / spaceW;
		const scaleY = spaceH === undefined ? 1 : h / spaceH;
		const sx = inPathSpace ? (value: number): number => value * scaleX : (value: number) => value;
		const sy = inPathSpace ? (value: number): number => value * scaleY : (value: number) => value;

		// Track pen position so arcTo conversion can derive the implicit
		// ellipse centre in the same way custom-geometry.ts does. Kept in shape
		// units (post-scale) so the arc converter sees the same space it emits.
		let penX = 0;
		let penY = 0;
		let moveX = 0;
		let moveY = 0;

		for (const cmd of path.commands) {
			switch (cmd.kind) {
				case 'moveTo': {
					const x = sx(resolveToken(cmd.x, vars));
					const y = sy(resolveToken(cmd.y, vars));
					parts.push(`M ${x} ${y}`);
					penX = x;
					penY = y;
					moveX = x;
					moveY = y;
					break;
				}
				case 'lnTo': {
					const x = sx(resolveToken(cmd.x, vars));
					const y = sy(resolveToken(cmd.y, vars));
					parts.push(`L ${x} ${y}`);
					penX = x;
					penY = y;
					break;
				}
				case 'quadBezTo': {
					const x1 = sx(resolveToken(cmd.x1, vars));
					const y1 = sy(resolveToken(cmd.y1, vars));
					const x2 = sx(resolveToken(cmd.x2, vars));
					const y2 = sy(resolveToken(cmd.y2, vars));
					parts.push(`Q ${x1} ${y1} ${x2} ${y2}`);
					penX = x2;
					penY = y2;
					break;
				}
				case 'cubicBezTo': {
					const x1 = sx(resolveToken(cmd.x1, vars));
					const y1 = sy(resolveToken(cmd.y1, vars));
					const x2 = sx(resolveToken(cmd.x2, vars));
					const y2 = sy(resolveToken(cmd.y2, vars));
					const x3 = sx(resolveToken(cmd.x3, vars));
					const y3 = sy(resolveToken(cmd.y3, vars));
					parts.push(`C ${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`);
					penX = x3;
					penY = y3;
					break;
				}
				case 'arcTo': {
					// Radii stay in the path's own space: the visual sweep angles are
					// converted there (a `cloud` lobe is a circle in its 43200 space),
					// then the engine scales the finished arc onto the shape box.
					const wR = resolveToken(cmd.wR, vars);
					const hR = resolveToken(cmd.hR, vars);
					const stAng = resolveToken(cmd.stAng, vars);
					const swAng = resolveToken(cmd.swAng, vars);
					const result = ooxmlArcToSvg(wR, hR, stAng, swAng, penX, penY, scaleX, scaleY);
					if (result) {
						parts.push(result.svg);
						penX = result.endX;
						penY = result.endY;
					}
					break;
				}
				case 'close': {
					parts.push('Z');
					penX = moveX;
					penY = moveY;
					break;
				}
			}
		}

		paths.push({ d: parts.join(' ').trim(), fill: path.fill, stroke: path.stroke });
	}

	const svgPath = paths
		.map((p) => p.d)
		.filter((d) => d !== '')
		.join(' ')
		.trim();
	// Only treat the geometry as stroke-only when it has paths and they *all*
	// opt out of fill; a mixed shape keeps its fill.
	const fillNone = paths.length > 0 && paths.every((p) => p.fill === 'none');

	// preset-text-rect-table.ts: an ECMA-verbatim `<a:rect>` override, tried
	// before this table's own (pre-COM-verification, gap G1) `def.rect`.
	let textRect: PresetShapeEvaluationResult['textRect'] = getPresetTextRect(
		name,
		w,
		h,
		adjustments,
	);
	if (!textRect && def.rect) {
		// rect tokens may themselves be inline formula strings (rare) or guide
		// references — handle both via parseFormula → evaluateFormula when the
		// string contains whitespace, otherwise resolveToken.
		const resolveRectToken = (token: string): number => {
			if (token.includes(' ')) {
				return evaluateFormula(parseFormula(token), vars);
			}
			return resolveToken(token, vars);
		};
		textRect = {
			l: resolveRectToken(def.rect.l),
			t: resolveRectToken(def.rect.t),
			r: resolveRectToken(def.rect.r),
			b: resolveRectToken(def.rect.b),
		};
	}

	const result: PresetShapeEvaluationResult = { svgPath, textRect, paths, fillNone };
	if (presetEvalCache.size >= MAX_PRESET_EVAL_CACHE) {
		presetEvalCache.clear();
	}
	presetEvalCache.set(cacheKey, result);
	return cloneEvalResult(result);
}
