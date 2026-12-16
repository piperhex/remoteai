import { sha256 } from '../digest/sha256';
import { sameBytes } from './diff-packages';
import { macroParts } from './macro-parts';
import { officeFileExtension } from './vba-content-types';
import { bytesReader } from './vba-edit-apply';
import { inspectVbaPackage } from './vba-part';
import { inspectSignatureParts } from './signature/package';

/** A project, its signatures and host data are one change, even when edited in separate parts. */
async function macroSnapshot(bytes: Uint8Array) {
	const source = await bytesReader(bytes, {});
	const info = await inspectVbaPackage(source.reader);
	if (info.suspicious) throw new Error('Ambiguous macro relationships');
	const { parts, customizationParts, customizationBindings, metadata } = await macroParts(
		source.reader,
		info,
	);
	const digests = [];
	const signatures = new Map<string, string>();
	let projectDigest: string | undefined;
	for (const name of [...parts].sort()) {
		const data = await source.part(name);
		if (!data) throw new Error('Missing macro part');
		const hash = Array.from(sha256(data)).join(',');
		if (name === info.partName) projectDigest = hash;
		if (info.signatureParts.includes(name)) signatures.set(name, hash);
		digests.push([name, hash]);
	}
	return {
		packageSigned: (await inspectSignatureParts(source.reader)).hasSignatures,
		enabled: info.macroEnabled,
		customizationParts,
		customizationBindings,
		extension: officeFileExtension(info.mainContentType),
		project: info.partName,
		projectDigest,
		signatures,
		signed: info.signed,
		related: info.relatedParts,
		sheets: info.macroSheetParts,
		content: JSON.stringify([
			metadata,
			info.partName,
			[...info.dataParts].sort(),
			[...info.signatureParts].sort(),
			[...info.macroSheetParts].sort(),
			digests,
		]),
	};
}

/** Never splice signatures from one branch onto code from another. A one-sided project
 * edit can travel together with an independent document edit. Removal requires recovery. */
export async function macroMergeIssue(
	base: Uint8Array,
	local: Uint8Array,
	remote: Uint8Array,
	merged: Uint8Array,
	checkBindings?: (base: Uint8Array, merged: Uint8Array) => Promise<string | undefined>,
): Promise<string | undefined> {
	try {
		const snapshots = new Map<Uint8Array, Awaited<ReturnType<typeof macroSnapshot>>>();
		const read = async (bytes: Uint8Array) => {
			const snapshot = snapshots.get(bytes) ?? (await macroSnapshot(bytes));
			snapshots.set(bytes, snapshot);
			return snapshot;
		};
		const original = await read(base);
		const left = await read(local);
		const right = await read(remote);
		const result = await read(merged);
		const versions = [original, left, right, result];
		if (
			(original.packageSigned && !sameBytes(base, merged)) ||
			(versions.some((v) => v.packageSigned) &&
				(!result.packageSigned || (merged !== local && merged !== remote)))
		)
			return 'Signed packages require explicit signature handling before merging.';
		if (versions.some((v) => v.extension !== original.extension))
			return 'The Office file format changed during editing.';
		if (!versions.some((v) => v.enabled || v.customizationParts.size)) return;
		for (const version of versions) {
			for (const binding of version.customizationBindings)
				if (!result.customizationBindings.has(binding))
					return 'Combining the edits would disconnect a custom ribbon, shortcut or toolbar relationship.';
			for (const name of version.customizationParts)
				if (!result.customizationParts.has(name))
					return 'Combining the edits would remove a custom ribbon, image, shortcut table or toolbar.';
		}
		if (
			original.signed &&
			result.projectDigest !== original.projectDigest &&
			[...original.signatures].some(([name, hash]) => result.signatures.get(name) === hash)
		)
			return 'The edited VBA project still carries a signature from the original project.';
		const sheets = new Set(result.sheets);
		const related = new Set(result.related);
		if (
			versions.some(
				(v) =>
					(v.project && !result.project) ||
					(v.signed && !result.signed) ||
					v.sheets.some((name) => !sheets.has(name)) ||
					v.related.some((name) => !related.has(name)),
			)
		)
			return 'Combining the edits would remove a project, host data, signature or macro sheet.';
		const expected = left.content === original.content ? right.content : left.content;
		if (
			(left.content !== original.content &&
				right.content !== original.content &&
				left.content !== right.content) ||
			result.content !== expected
		)
			return versions.some((v) => v.customizationParts.size)
				? 'The custom ribbon, shortcut, toolbar and macro changes require a single consistent version.'
				: 'The macro changes cannot be combined without altering code or its related parts.';
		if (checkBindings && (original.project || original.sheets.length))
			return await checkBindings(base, merged);
	} catch {
		return 'The macro relationships could not be reconciled.';
	}
}
