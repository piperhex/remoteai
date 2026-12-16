// Where Excel's engine kits are kept once they have loaded (`engine-registry.ts`). A leaf module:
// each kit registers itself here when it is evaluated, and its loader and the light modules that
// call into it read it from here.
import { engineState } from './engine-registry';
import type { XlsxChartKit } from './chart-kit';
import type { XlsxGeometryKit } from './geometry-kit';
import type { XlsxSmartArtKit } from './smart-art-kit';
import type { XlsxShapePaintKit } from './layout/shape-paint-kit';

export const chartEngineState = engineState<XlsxChartKit>('xlsx.chartEngine.v1');
export const smartArtEngineState = engineState<XlsxSmartArtKit>('xlsx.smartArtEngine.v1');
export const geometryEngineState = engineState<XlsxGeometryKit>('xlsx.geometryEngine.v1');
export const shapePaintEngineState = engineState<XlsxShapePaintKit>('xlsx.shapePaintEngine.v1');
