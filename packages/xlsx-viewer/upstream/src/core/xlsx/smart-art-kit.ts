// The SmartArt engine of Excel: the diagram edits and the part writers, which lay a diagram out
// again with the shared layout engine. Loaded on demand by `smart-art-engine.ts`; see
// `engine-registry.ts`. Reading a diagram's parts stays in the workbook reader, which is light.
import { registerEngineKit } from './engine-registry';
import { smartArtEngineState } from './engine-state';
import {
	changeSmartArtLayout,
	editSmartArt,
	formatSmartArt,
	insertSmartArt,
} from './edit/smart-art';
import { writeEditedSmartArt, writeInsertedSmartArt } from './write/smart-art';
// The layout engine draws with the preset shape geometry: register it too.
import './geometry-kit';

export const XLSX_SMART_ART_KIT = {
	changeSmartArtLayout,
	editSmartArt,
	formatSmartArt,
	insertSmartArt,
	writeEditedSmartArt,
	writeInsertedSmartArt,
};

export type XlsxSmartArtKit = typeof XLSX_SMART_ART_KIT;

registerEngineKit(smartArtEngineState, XLSX_SMART_ART_KIT);
