// Excel's SmartArt UI (`smartart-kit.ts`) on first use. Callers that must stay synchronous (the
// grid painter, the ribbon's gallery state) read `loadedSmartArtKit()` and, while it is undefined,
// start the load and paint again once it resolves.
import { loadXlsxSmartArtEngine } from 'ooxml-core/xlsx';

export type SmartArtKit = typeof import('./smartart-kit');

let kit: SmartArtKit | undefined;
let loading: Promise<SmartArtKit> | undefined;

/** The SmartArt UI when it has loaded, else undefined. */
export const loadedSmartArtKit = (): SmartArtKit | undefined => kit;

/** Loads the SmartArt UI once; a failed load is retried by the next call. */
export function loadSmartArtKit(): Promise<SmartArtKit> {
	// The core's SmartArt engine (edits, part writers) loads with it: every SmartArt edit runs here.
	loading ??= Promise.all([import('./smartart-kit'), loadXlsxSmartArtEngine()]).then(
		([module]) => (kit = module),
		(error: unknown) => {
			loading = undefined;
			throw error;
		},
	);
	return loading;
}
