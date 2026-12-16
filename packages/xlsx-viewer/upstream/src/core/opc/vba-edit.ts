/**
 * Replaces, adds and removes the VBA project of an Office package as a pure package transform:
 * the plan names the items to write and remove, and the caller applies it to its own package
 * representation. Any change to the project invalidates its signatures, so they are dropped.
 * The project bytes are opaque here; nothing is parsed or run.
 */
import { buildContentTypesXml, contentTypeForPart } from './content-types';
import { captureVbaOptions, isVbaBuffer, isVbaProjectType } from './vba-sign';
import { isRelationshipsItem } from './relationships';
import type { Relationship } from './relationships';
import { partNameKey } from './part-names';
import {
	VBA_CONTENT_TYPES,
	VBA_RELATIONSHIP_TYPES,
	isVbaSignatureRelationship,
	officeMainType,
	type OfficeMainType,
} from './vba-content-types';
import {
	CONTENT_TYPES_ITEM,
	DEFAULT_MAX_PROJECT_BYTES,
	EMPTY_VBA_DATA,
	PlanBuilder,
	VbaPackageError,
	folderOf,
	targetFrom,
	type VbaEditOptions,
	type VbaPackageEdit,
} from './vba-edit-plan';
import {
	adoptMainPart,
	protectDocumentParts,
	removeInvalidatedSignatures,
	stripForeignProjects,
} from './vba-edit-package';
import {
	PackageNameIndex,
	inspectVbaPackage,
	readContentTypes,
	readPartRelationships,
	type VbaPackageInfo,
	type VbaPackageReader,
} from './vba-part';

/**
 * Plans putting `project` (the bytes of a `vbaProject.bin`) into a package, or, for `null`,
 * taking the project out. Adding switches the main content type to its macro-enabled form and
 * adds the relationship, the content type and, for Word, the supplemental data part the spec
 * requires; replacing keeps the project's part name and its data part; removing switches back to
 * the macro-free form. Either way every signature of the project, and any project the main part
 * does not refer to, is dropped.
 */
export async function planVbaProjectEdit(
	reader: VbaPackageReader,
	project: Uint8Array | null,
	options: VbaEditOptions = {},
): Promise<VbaPackageEdit> {
	return prepareVbaEdit(project, options)(reader);
}

/** Validate before allocating, and detach the replacement buffers before the
 * first asynchronous package read. Only an explicit null requests removal. */
export function prepareVbaEdit(project: Uint8Array | null, options: VbaEditOptions) {
	if (project !== null && (!isVbaBuffer(project) || project.byteLength === 0))
		throw new TypeError('Supply nonempty VBA project bytes, or null to remove the project.');
	const maxBytes = options.maxProjectBytes ?? DEFAULT_MAX_PROJECT_BYTES;
	const data = options.wordVbaData;
	const dataBytes = typeof data === 'string' ? data.length : (data?.byteLength ?? 0);
	if (
		!Number.isSafeInteger(maxBytes) ||
		maxBytes < 0 ||
		(project && project.byteLength > maxBytes) ||
		dataBytes > maxBytes ||
		(typeof data === 'string' && new TextEncoder().encode(data).byteLength > maxBytes)
	)
		throw new VbaPackageError('project-too-large', `The VBA project is over ${maxBytes} bytes.`);
	const captured = captureVbaOptions({ ...options, vbaProject: project });
	return (reader: VbaPackageReader) =>
		planCapturedEdit(reader, captured.vbaProject, captured.wordVbaData, captured.mainPart);
}

async function planCapturedEdit(
	reader: VbaPackageReader,
	project: Uint8Array | null,
	data: Uint8Array | string | undefined,
	mainPart: string | undefined,
): Promise<VbaPackageEdit> {
	const info = await inspectVbaPackage(reader, mainPart);
	for (const name of [info.partName, ...info.relatedParts]) {
		if (name && (isRelationshipsItem(name) || partNameKey(name) === '[content_types].xml'))
			throw new Error(`Cannot use package metadata as a VBA part: ${name}.`);
	}
	const main = officeMainType(info.mainContentType);
	// Taking macros out needs no main type: a package Office would not open still loses them.
	if (project && (!info.mainPart || !main))
		throw new VbaPackageError('not-office-package', 'The package has no Office main part.');
	const index = new PackageNameIndex(reader.names);
	const plan = new PlanBuilder(reader, index, await readContentTypes(reader));
	// The part the product loaded and saves becomes the one main part, and no other part keeps a
	// project relationship, so the package runs only what its main part declares.
	if (info.mainPart && !info.isPackageMain) await adoptMainPart(plan, info.mainPart);
	await stripForeignProjects(plan, info.mainPart, project ? info.partName : undefined);
	for (const item of info.unreferencedProjects) {
		plan.remove(item);
		plan.notice('unreferenced-project-removed');
	}
	for (const item of info.signatureParts) plan.remove(item);
	if (info.signatureParts.length) plan.notice('signatures-removed');
	const mainContentType = project
		? await putProject(plan, info, main!, project, data)
		: await takeProject(plan, info, main);
	if (info.mainPart && mainContentType && mainContentType !== info.mainContentType)
		plan.setType(info.mainPart, mainContentType);
	if (plan.typesChanged) {
		const item = index.find(CONTENT_TYPES_ITEM) ?? CONTENT_TYPES_ITEM;
		plan.writes.set(item, buildContentTypesXml(plan.types));
	}
	const extension = officeMainType(mainContentType)?.extension ?? main?.extension;
	await protectDocumentParts(plan, info.mainPart);
	await removeInvalidatedSignatures(plan);
	return {
		writes: plan.writes,
		removes: plan.removes,
		notices: plan.notices,
		...(mainContentType ? { mainContentType } : {}),
		...(extension ? { extension } : {}),
	};
}

const isProjectRelationship = (relationship: Relationship): boolean =>
	relationship.type === VBA_RELATIONSHIP_TYPES.vbaProject;

async function putProject(
	plan: PlanBuilder,
	info: VbaPackageInfo,
	main: OfficeMainType,
	project: Uint8Array,
	data: Uint8Array | string | undefined,
): Promise<string> {
	const mainPart = info.mainPart!;
	// Adding a project makes the file macro-enabled, which would make Excel 4.0 macro sheets the
	// package never declared runnable: the caller removes them first.
	if (!main.macroEnabled && info.macroSheetParts.length)
		throw new VbaPackageError(
			'untrusted-macro-sheets',
			'The workbook has macro sheets its file type does not declare; remove them before adding a VBA project.',
		);
	const folder = folderOf(mainPart);
	const item = info.partName ?? plan.freeName(folder, 'vbaProject', 'bin');
	plan.writes.set(item, project);
	if (!isVbaProjectType(contentTypeForPart(plan.types, item)))
		plan.setType(item, VBA_CONTENT_TYPES.vbaProject);
	const key = partNameKey(item);
	// A package may hold only one project: any other the main part relates to goes.
	for (const { relationship, target } of await readPartRelationships(
		plan.reader,
		plan.index,
		mainPart,
	)) {
		const other = plan.index.find(target);
		if (isProjectRelationship(relationship) && other && partNameKey(other) !== key)
			plan.remove(other);
	}
	await plan.relink(
		mainPart,
		(relationship, target) =>
			isProjectRelationship(relationship) &&
			(!info.partName ||
				partNameKey(target) !== key ||
				relationship.id !== info.projectRelationshipId),
		info.partName
			? []
			: [
					{
						type: VBA_RELATIONSHIP_TYPES.vbaProject,
						target: targetFrom(mainPart, item),
						mode: 'Internal',
					},
				],
	);
	plan.notice(info.partName ? 'project-replaced' : 'project-added');
	const word = main.product === 'word';
	// Supplemental data belongs to a specific project. Never borrow another
	// project's event bindings when consolidating duplicate relationships.
	const bindings =
		word && info.partName ? await readPartRelationships(plan.reader, plan.index, item) : [];
	const binding = bindings.find(
		({ relationship, target }) =>
			relationship.type === VBA_RELATIONSHIP_TYPES.wordVbaData && plan.index.find(target),
	);
	const kept = binding && plan.index.find(binding.target);
	const dataItem = word && !kept ? plan.freeName(folder, 'vbaData', 'xml') : undefined;
	if (dataItem) {
		plan.writes.set(dataItem, data ?? EMPTY_VBA_DATA);
		plan.setType(dataItem, VBA_CONTENT_TYPES.wordVbaData);
	} else if (word && kept) {
		// The data part binds the old project's macros to document events: it is replaced too.
		plan.writes.set(kept, data ?? EMPTY_VBA_DATA);
		plan.setType(kept, VBA_CONTENT_TYPES.wordVbaData);
		if (data === undefined) plan.notice('word-vba-data-reset');
	}
	for (const extra of info.dataParts) if (extra !== kept) plan.remove(extra);
	// Preserve unrelated extensions on the project. Only its signatures and superseded
	// supplemental data relationships are invalidated by the replacement.
	await plan.relink(
		item,
		(relationship) =>
			isVbaSignatureRelationship(relationship.type) ||
			(relationship.type === VBA_RELATIONSHIP_TYPES.wordVbaData &&
				relationship.id !== binding?.relationship.id),
		dataItem
			? [
					{
						type: VBA_RELATIONSHIP_TYPES.wordVbaData,
						target: targetFrom(item, dataItem),
						mode: 'Internal',
					},
				]
			: [],
	);
	if (!main.macroEnabled) plan.notice('made-macro-enabled');
	return main.macroType;
}

async function takeProject(
	plan: PlanBuilder,
	info: VbaPackageInfo,
	main: OfficeMainType | undefined,
): Promise<string | undefined> {
	const mainPart = info.mainPart;
	const projectItems: string[] = [];
	for (const { relationship, target } of mainPart
		? await readPartRelationships(plan.reader, plan.index, mainPart)
		: []) {
		const item = plan.index.find(target);
		if (isProjectRelationship(relationship) && item) projectItems.push(item);
	}
	for (const item of [...projectItems, ...info.dataParts]) plan.remove(item);
	if (projectItems.length) plan.notice('project-removed');
	if (mainPart) await plan.relink(mainPart, isProjectRelationship);
	// A default that typed the project (`.bin`, or any other extension) goes too, unless another
	// item still relies on it. One pass over the items, so many defaults cost no more.
	const overridden = new Set([...plan.types.overrides.keys()].map(partNameKey));
	const inUse = new Set<string>();
	for (const name of plan.reader.names) {
		const key = partNameKey(name);
		const dot = key.lastIndexOf('.');
		if (dot > key.lastIndexOf('/') && !plan.removes.has(name) && !overridden.has(key))
			inUse.add(key.slice(dot + 1));
	}
	for (const [extension, type] of [...plan.types.defaults])
		if (isVbaProjectType(type) && !inUse.has(extension)) {
			plan.types.defaults.delete(extension);
			plan.typesChanged = true;
		}
	if (!main?.macroEnabled) return info.mainContentType;
	if (!main.macroFreeType) {
		plan.notice('kept-macro-enabled-add-in');
		return main.macroType;
	}
	if (info.macroSheetParts.length) {
		plan.notice('kept-macro-enabled-macro-sheets');
		return main.macroType;
	}
	plan.notice('made-macro-free');
	return main.macroFreeType;
}
