// Excel's heavy engines (charts, SmartArt, preset shape geometry) are kits a workbook without such
// an object never downloads. Each kit is one object its module registers in a state record when it
// is evaluated; the light modules read it from there, so a kit and its loader never import each
// other at evaluation time. The records live on `globalThis` (`sharedRecord`), so every published
// entry that holds a copy of these modules sees a kit any of them has loaded. A leaf module.
import { sharedRecord } from '../docx/shared-state';

export interface EngineState<K> {
	kit: K | undefined;
	loading: Promise<void> | undefined;
	listeners: Set<() => void>;
}

/** The process-wide state of the engine `name` (`ooxml-core.<name>`). */
export const engineState = <K>(name: string): EngineState<K> =>
	sharedRecord<EngineState<K>>(name, () => ({
		kit: undefined,
		loading: undefined,
		listeners: new Set(),
	}));

/** Records `kit`; called by the kit's module when it is evaluated. */
export function registerEngineKit<K>(state: EngineState<K>, kit: K): void {
	state.kit ??= kit;
}

export interface Engine<K> {
	/** Loads the kit once; a failed load is retried by the next call. */
	load(): Promise<void>;
	/** Whether the kit has loaded. */
	ready(): boolean;
	/** Calls `listener` each time the kit finishes loading; returns the unsubscribe function. */
	on(listener: () => void): () => void;
	/** The loaded kit; throws when it has not loaded (a caller that met the object loaded it). */
	kit(): K;
	/** The kit when it has loaded, else undefined (and the load is started). */
	loaded(): K | undefined;
}

/** The loader of an engine whose kit `importKit` imports (`import('./x-kit')` in the caller). */
export function engine<K>(
	state: EngineState<K>,
	importKit: () => Promise<K>,
	missing: string,
): Engine<K> {
	const load = (): Promise<void> => {
		if (state.kit) return Promise.resolve();
		state.loading ??= importKit().then(
			(kit) => {
				state.kit ??= kit;
				for (const listener of [...state.listeners]) listener();
			},
			(error: unknown) => {
				state.loading = undefined;
				throw error;
			},
		);
		return state.loading;
	};
	return {
		load,
		ready: () => state.kit !== undefined,
		on(listener) {
			state.listeners.add(listener);
			return () => state.listeners.delete(listener);
		},
		kit() {
			if (!state.kit) throw new Error(missing);
			return state.kit;
		},
		loaded() {
			if (!state.kit) void load().catch(() => undefined);
			return state.kit;
		},
	};
}
