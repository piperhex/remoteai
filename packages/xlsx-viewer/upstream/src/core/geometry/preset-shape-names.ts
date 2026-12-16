// The names the preset shape evaluator draws (`lookupPresetShape`), without its definitions: an
// editor that only validates a preset name (Excel's Insert Shape and Change Shape) does not load
// the geometry. `preset-shape-names.test.ts` keeps this list equal to the evaluator's table.
import { ST_SHAPE_TYPE_VALUES } from './preset-geometry-names';

/** Shapes the evaluator draws beyond `ST_ShapeType` (legacy and internal names). */
const EXTRA_PRESET_SHAPES = [
	'cylinder',
	'pentArrow',
	'flowChartStoredData',
	'bentArrowCallout',
	'bentUpArrowCallout',
	'diamondTabs',
	'mathFunction',
] as const;

let names: Set<string> | undefined;
let lowercase: Set<string> | undefined;

/** Every preset name the evaluator draws, exactly as its table keys them. */
export function presetShapeNames(): ReadonlySet<string> {
	names ??= new Set([...ST_SHAPE_TYPE_VALUES, ...EXTRA_PRESET_SHAPES]);
	return names;
}

/** Whether `lookupPresetShape(name)` finds a definition (exact, then case-insensitive). */
export function isPresetShapeName(name: string): boolean {
	if (!name) return false;
	if (presetShapeNames().has(name)) return true;
	lowercase ??= new Set([...presetShapeNames()].map((key) => key.toLowerCase()));
	return lowercase.has(name.toLowerCase());
}
