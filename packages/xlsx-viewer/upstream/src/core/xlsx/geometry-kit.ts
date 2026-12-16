// The preset shape geometry Excel draws shapes and picture outlines with. Loaded on demand by
// `geometry-engine.ts`; see `engine-registry.ts`.
import { evaluatePresetShape, lookupPresetShape } from '../geometry/preset-shape-evaluator';
import { registerEngineKit } from './engine-registry';
import { geometryEngineState } from './engine-state';

export const XLSX_GEOMETRY_KIT = { evaluatePresetShape, lookupPresetShape };

export type XlsxGeometryKit = typeof XLSX_GEOMETRY_KIT;

registerEngineKit(geometryEngineState, XLSX_GEOMETRY_KIT);
