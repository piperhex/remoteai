/**
 * The bounds a VBA project is read and edited under. Every byte of a project is untrusted, so the
 * reader caps the project part, each decompressed stream, the whole decompressed project, the
 * module and reference counts, one dir record and the storage walk, and the model caps the source
 * text an edit may produce. A project over a limit is reported as unreadable (or the edit is
 * refused), never read without bound.
 */
import { VbaModelError } from './errors';

export interface VbaModelLimits {
	/** Largest `vbaProject.bin` part accepted, in bytes (default 64 MiB). */
	readonly maxProjectBytes: number;
	/** Largest decompressed size of one stream (the dir stream, a module's source); 4 MiB. */
	readonly maxStreamBytes: number;
	/** Largest decompressed size of the whole project; 32 MiB. */
	readonly maxTotalBytes: number;
	/** Most modules in a project; 1024. */
	readonly maxModules: number;
	/** Most references in a project; 1024. */
	readonly maxReferences: number;
	/** Largest single dir record or PROJECT stream line, in bytes; 64 KiB. */
	readonly maxRecordBytes: number;
	/** Most storages and streams below the project root; 8192. */
	readonly maxEntries: number;
	/** Longest source of one module, in UTF-16 code units; 2 MiB. */
	readonly maxModuleChars: number;
	/** Longest source of every module together, in UTF-16 code units; 16 MiB. */
	readonly maxTotalChars: number;
}

const MIB = 1024 * 1024;

export const DEFAULT_VBA_MODEL_LIMITS: VbaModelLimits = Object.freeze({
	maxProjectBytes: 64 * MIB,
	maxStreamBytes: 4 * MIB,
	maxTotalBytes: 32 * MIB,
	maxModules: 1024,
	maxReferences: 1024,
	maxRecordBytes: 64 * 1024,
	maxEntries: 8192,
	maxModuleChars: 2 * MIB,
	maxTotalChars: 16 * MIB,
});

/** The defaults with `limits` over them; every value must be a non-negative whole number. */
export function resolveVbaModelLimits(limits: Partial<VbaModelLimits> = {}): VbaModelLimits {
	const out: Record<string, number> = { ...DEFAULT_VBA_MODEL_LIMITS };
	for (const [name, value] of Object.entries(limits)) {
		if (!(name in DEFAULT_VBA_MODEL_LIMITS)) continue;
		if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0)
			throw new VbaModelError('invalid-argument', `The VBA limit ${name} must be a whole number.`);
		out[name] = value;
	}
	return out as unknown as VbaModelLimits;
}
