import {
	decodeVbaText,
	encodeVbaText,
	readVbaProject,
	type VbaModule,
	type VbaProject,
} from '@christophervr/ole2/vba';
import { deepEqual } from '../opc/model-equality';
import { sameBytes } from '../opc/diff-packages';
import { VbaModelError } from './errors';
import type { VbaModelLimits } from './limits';

function refuse(item: string): never {
	throw new VbaModelError('invalid-argument', `Saving would change ${item} in the VBA project.`);
}

function designerFrame(project: VbaProject, module: VbaModule): Uint8Array | undefined {
	return project.preserved.find(
		({ path }) =>
			path.length === 2 &&
			path[0]?.toLowerCase() === module.streamName.toLowerCase() &&
			path[1]?.toLowerCase() === '\u0003vbframe',
	)?.data;
}

/** A designer rename rewrites VBFrame as well as the module source. Require
 * the same bytes outside the opening form name, including opaque captions. */
export function requireDesignerRename(
	before: VbaProject,
	after: VbaProject,
	original: VbaModule,
	renamed: VbaModule,
): void {
	const frame = designerFrame(before, original);
	const result = designerFrame(after, renamed);
	if (!frame || !result) refuse('a missing UserForm frame');
	const page = before.info.codePage;
	const text = decodeVbaText(frame, page);
	const match = /^Begin \{[^}\r\n]*\}[ \t]+([^\s]+)/m.exec(text);
	if (
		!match ||
		match[1]!.toLowerCase() !== original.name.toLowerCase() ||
		!sameBytes(encodeVbaText(text, page), frame)
	)
		refuse('the original UserForm frame');
	const end = match.index + match[0].length;
	const expected = text.slice(0, end - match[1]!.length) + renamed.name + text.slice(end);
	if (!sameBytes(encodeVbaText(expected, page), result)) refuse('unrelated UserForm properties');
}

/** Compare the saved project with the staged edit. The codec rebuilds
 * compilation caches and storage order. Neither is a source of user data. */
export function requireProjectContents(
	project: VbaProject,
	bytes: Uint8Array,
	limits: VbaModelLimits,
): void {
	if (bytes.length > limits.maxProjectBytes)
		throw new VbaModelError(
			'limit-exceeded',
			'The saved VBA project exceeds the project size limit.',
		);
	const saved = readVbaProject(bytes, { limits });
	if (!saved.report?.hasVbaProjectStream || saved.report.diagnostics.length)
		refuse('the project structure');
	if (saved.modules.length !== project.modules.length) refuse('the module count');
	for (const [index, module] of project.modules.entries()) {
		const output = saved.modules[index]!;
		if (
			module.name !== output.name ||
			module.streamName !== output.streamName ||
			module.source !== output.source ||
			module.kind !== output.kind ||
			module.docString !== output.docString ||
			module.helpContext !== output.helpContext ||
			module.private !== output.private ||
			module.readOnly !== output.readOnly ||
			(module.documentTypeLibVersion ?? '&H00000000') !==
				(output.documentTypeLibVersion ?? '&H00000000')
		)
			refuse(`module ${module.name}`);
		// Unedited modules may contain source bytes not representable in
		// Unicode. Equal decoded strings alone would miss a lossy transcode.
		const original = module.originalSource;
		if (
			original &&
			module.source === original.text &&
			(!output.originalSource || !sameBytes(original.bytes, output.originalSource.bytes))
		)
			refuse(`the original source bytes of ${module.name}`);
	}
	if (!deepEqual(project.references, saved.references)) refuse('the library references');
	const names = new Set(project.modules.map((module) => module.name.toLowerCase()));
	const workspace = project.workspace.filter(
		(line) =>
			line.includes('=') && names.has(line.slice(0, line.indexOf('=')).trim().toLowerCase()),
	);
	if (!deepEqual(workspace, saved.workspace)) refuse('the module workspace');
	if (
		project.projectId !== saved.projectId ||
		!deepEqual(project.info, saved.info) ||
		!deepEqual(project.packages, saved.packages) ||
		!deepEqual(project.hostExtenders, saved.hostExtenders) ||
		!deepEqual(project.extraProperties, saved.extraProperties) ||
		!deepEqual(project.extraSections, saved.extraSections) ||
		project.exeName32 !== saved.exeName32 ||
		project.versionCompatible32 !== saved.versionCompatible32 ||
		!deepEqual(project.rootClsid, saved.rootClsid) ||
		!deepEqual(project.protection, saved.protection)
	)
		refuse('the project metadata');
	const byPath = new Map(saved.preserved.map((entry) => [JSON.stringify(entry.path), entry]));
	if (byPath.size !== saved.preserved.length) refuse('the storage directory');
	for (const entry of project.preserved) {
		const key = JSON.stringify(entry.path);
		if (!deepEqual(entry, byPath.get(key))) refuse('a preserved storage or designer stream');
		byPath.delete(key);
	}
	if (byPath.size) refuse('the storage directory');
}
