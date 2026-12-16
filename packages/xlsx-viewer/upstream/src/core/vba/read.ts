/**
 * Reads the VBA project of an Office package into a `VbaProjectModel`. Only a project the package
 * trusts (`inspectVbaPackage` in `ooxml-core/opc/vba`: macro-enabled as loaded, one project related
 * from the main part) is read; anything else is reported, never parsed. Every byte goes through
 * the codec's bounded reader with the model's limits, so a hostile project ends as `unreadable`.
 */
import { VbaError, readVbaProject as readCodecProject } from '@christophervr/ole2/vba';
import {
	inspectVbaPackage,
	mapPackageReader,
	zipPackageReader,
	type VbaPackageInfo,
	type VbaSuspicion,
} from '../opc/vba';
import { openZip, type ZipLimits } from '../opc/zip-limits';
import { resolveVbaModelLimits, type VbaModelLimits } from './limits';
import type { VbaProjectModel } from './project';
import { projectModel } from './project-state';
import type { VbaHostProduct, VbaSignatureInfo } from './types';

/**
 * What reading found:
 * - `none`: the package has no VBA project;
 * - `untrusted`: it has one the package does not declare as runnable (see `suspicion`); it is
 *   never shown nor run, and a product's save drops it;
 * - `unreadable`: a trusted project that is malformed or over a limit (`reason`);
 * - `ok`: the project (locked ones included: see `VbaProjectModel.locked`).
 */
export type VbaProjectRead =
	| { readonly status: 'none' }
	| {
			readonly status: 'untrusted';
			readonly suspicion: readonly VbaSuspicion[];
			readonly message: string;
	  }
	| {
			readonly status: 'unreadable';
			readonly reason: 'malformed' | 'limit-exceeded';
			readonly message: string;
	  }
	| { readonly status: 'ok'; readonly project: VbaProjectModel };

export interface ReadVbaProjectOptions {
	readonly limits?: Partial<VbaModelLimits>;
	/** Limits on the package archive; the shared ZIP defaults otherwise. */
	readonly zip?: ZipLimits;
	/** The main part the product loaded, when it may differ from the package's. */
	readonly mainPart?: string;
}

export interface ReadVbaProjectBinOptions {
	readonly host: VbaHostProduct;
	readonly limits?: Partial<VbaModelLimits>;
	/** The signatures the package relates to the project (none by default). */
	readonly signature?: VbaSignatureInfo;
}

const UNSIGNED: VbaSignatureInfo = Object.freeze({ signed: false, parts: Object.freeze([]) });

const unreadable = (error: unknown): VbaProjectRead => ({
	status: 'unreadable',
	reason:
		(error instanceof VbaError && error.code === 'limit-exceeded') ||
		(error instanceof Error && 'code' in error && error.code === 'ZIP_BOMB')
			? 'limit-exceeded'
			: 'malformed',
	message: error instanceof Error ? error.message : 'The VBA project could not be read.',
});

/** Reads `vbaProject.bin` bytes (the project storage) of a package of `host`. */
export function readVbaProjectBin(
	bytes: Uint8Array,
	options: ReadVbaProjectBinOptions,
): VbaProjectRead {
	const limits = resolveVbaModelLimits(options.limits);
	if (bytes.byteLength > limits.maxProjectBytes)
		return {
			status: 'unreadable',
			reason: 'limit-exceeded',
			message: `The VBA project is larger than ${limits.maxProjectBytes} bytes.`,
		};
	let project;
	try {
		project = readCodecProject(bytes, {
			limits: {
				maxStreamBytes: limits.maxStreamBytes,
				maxTotalBytes: limits.maxTotalBytes,
				maxModules: limits.maxModules,
				maxReferences: limits.maxReferences,
				maxRecordBytes: limits.maxRecordBytes,
				maxEntries: limits.maxEntries,
			},
		});
	} catch (error) {
		return unreadable(error);
	}
	let total = 0;
	for (const module of project.modules) {
		total += module.source.length;
		if (module.source.length > limits.maxModuleChars || total > limits.maxTotalChars)
			return {
				status: 'unreadable',
				reason: 'limit-exceeded',
				message: 'The VBA project holds more code than this application reads.',
			};
	}
	return {
		status: 'ok',
		project: projectModel(
			{
				project,
				host: options.host,
				limits,
				signature: options.signature ?? UNSIGNED,
				created: false,
			},
			bytes,
		),
	};
}

async function readInspectedProject(
	info: VbaPackageInfo,
	part: (name: string) => Uint8Array | undefined | Promise<Uint8Array | undefined>,
	limits: VbaModelLimits,
): Promise<VbaProjectRead> {
	if (!info.hasProject && !info.suspicious) return { status: 'none' };
	if (!info.trusted || info.suspicious || !info.partName || !info.product)
		return {
			status: 'untrusted',
			suspicion: info.suspicion,
			message: 'The package does not declare a trusted VBA project.',
		};
	const bytes = await part(info.partName);
	if (!bytes) return unreadable(new Error('The VBA project part is missing.'));
	return readVbaProjectBin(bytes, {
		host: info.product,
		limits,
		signature: { signed: info.signed, parts: info.signatureParts },
	});
}

/** For a loader that already opened the archive, including a decrypted workbook. Inspect
 * the source relationships directly, before any save can rewrite the package. */
export async function readVbaProjectParts(
	parts: ReadonlyMap<string, Uint8Array>,
	options: Omit<ReadVbaProjectOptions, 'zip'> = {},
): Promise<VbaProjectRead> {
	const limits = resolveVbaModelLimits(options.limits);
	try {
		const info = await inspectVbaPackage(mapPackageReader(parts), options.mainPart);
		return await readInspectedProject(info, (name) => parts.get(name), limits);
	} catch (error) {
		return unreadable(error);
	}
}

/**
 * Reads the project of an Office package (`.xlsm`, `.docm`, `.pptm`, `.vsdm` and their template
 * and add-in forms). The archive is opened once, under `options.zip` and with no entry inflated
 * past the project size limit.
 */
export async function readVbaProject(
	input: Uint8Array | ArrayBuffer,
	options: ReadVbaProjectOptions = {},
): Promise<VbaProjectRead> {
	const limits = resolveVbaModelLimits(options.limits);
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	try {
		const zip = await openZip(bytes, {
			...options.zip,
			maxEntryBytes: Math.min(options.zip?.maxEntryBytes ?? Infinity, limits.maxProjectBytes),
		});
		const info = await inspectVbaPackage(zipPackageReader(zip), options.mainPart);
		return await readInspectedProject(info, (name) => zip.file(name)?.async('uint8array'), limits);
	} catch (error) {
		return unreadable(error);
	}
}
