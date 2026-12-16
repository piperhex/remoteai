/**
 * Finds the VBA project of an Office package and the parts related to it, from the package's own
 * relationships and content types ([MS-OFFMACRO2] 2.1.1, 2.2.1, 2.3.1). Read-only and format-neutral:
 * every product's loader asks the same questions (has macros, signed, macro-enabled, suspicious).
 * The project bytes are never parsed here, and nothing is ever run.
 */
import { contentTypeForPart, parseContentTypes, type ContentTypes } from './content-types';
import { partNameKey } from './part-names';
import { RELATIONSHIP_TYPES } from './relationship-types';
import { isVbaProjectType } from './vba-sign';
import {
	parseRelationships,
	relationshipsPartFor,
	resolvePartPath,
	type Relationship,
} from './relationships';
import {
	VBA_RELATIONSHIP_TYPES,
	contentTypeKey,
	isMacroSheetRelationship,
	isVbaProjectPartName,
	isVbaSignatureRelationship,
	officeMainType,
	type OfficeDocumentKind,
	type OfficeProduct,
} from './vba-content-types';

/** The package view the VBA helpers read: item names and, on demand, the text of an item. */
export interface VbaPackageReader {
	/** Every ZIP item name of the package (no leading slash). */
	readonly names: readonly string[];
	/** The text of an item (UTF-8), or undefined when it does not exist. */
	text(name: string): Promise<string | undefined> | string | undefined;
}

/**
 * Why a VBA project is not trusted as runnable: `main-part-mismatch` (the part the product loaded
 * is not the package's one main part: the relationship to it is missing, external, ambiguous or
 * names an absent part), `not-macro-enabled` (the package carries a project
 * or macro sheets but its main content type does not advertise macros), `unreferenced-project` (a
 * project part the main part does not relate to), `multiple-projects` (more than one project
 * relationship; [MS-OFFMACRO2] allows at most one), `unresolved-project` (a project relationship
 * that is external or names no part), `unresolved-macro-part` (a missing macro sheet, host
 * data or signature target), `malformed-relationships` (relationships that do not parse).
 */
export type VbaSuspicion =
	| 'main-part-mismatch'
	| 'not-macro-enabled'
	| 'unreferenced-project'
	| 'multiple-projects'
	| 'unresolved-project'
	| 'unresolved-macro-part'
	| 'malformed-relationships';

/** The plain, read-only VBA state a product exposes on its loaded model. */
export interface VbaDescriptor {
	/** A VBA project part is related from the main part and present. */
	readonly hasProject: boolean;
	/** The project part's ZIP item name (`xl/vbaProject.bin`), when there is one. */
	readonly partName?: string;
	/** The main content type is a macro-enabled one. */
	readonly macroEnabled: boolean;
	/**
	 * The one decision every save takes its macros from: the package was macro-enabled as loaded
	 * and its main part relates exactly one project, which is present. Only a trusted project is
	 * kept as runnable; file names and formats play no part.
	 */
	readonly trusted: boolean;
	/** The main part relates Excel 4.0 macro sheets (runnable only in a macro-enabled package). */
	readonly macroSheets: boolean;
	readonly kind?: OfficeDocumentKind;
	/** The project has at least one signature part (legacy, agile or V3). */
	readonly signed: boolean;
	/** The project must not be treated as runnable (see {@link VbaSuspicion}). */
	readonly suspicious: boolean;
	readonly suspicion: readonly VbaSuspicion[];
	/** The data and signature parts related to the project. */
	readonly relatedParts: readonly string[];
}

/** Everything {@link inspectVbaPackage} learns about a package's macros. */
export interface VbaPackageInfo extends VbaDescriptor {
	readonly product?: OfficeProduct;
	/** The main part's ZIP item name: the part the product loaded, when it names one. */
	readonly mainPart?: string;
	/** {@link mainPart} is the package's one main part (only then can its macros be trusted). */
	readonly isPackageMain: boolean;
	readonly mainContentType?: string;
	/** Id of the main part's relationship to the project. */
	readonly projectRelationshipId?: string;
	/** Word's VBA supplemental data parts (`vbaData.xml`). */
	readonly dataParts: readonly string[];
	readonly signatureParts: readonly string[];
	/** Excel 4.0 macro sheets the workbook relates to. */
	readonly macroSheetParts: readonly string[];
	/** VBA project parts the main part does not relate to. */
	readonly unreferencedProjects: readonly string[];
	/** The package holds a project or macro sheets, advertised or not. */
	readonly hasMacros: boolean;
}

/** Package item names by their OPC part-name key (ASCII case-insensitive). */
export class PackageNameIndex {
	readonly #byKey = new Map<string, string>();
	constructor(names: Iterable<string>) {
		for (const name of names)
			if (!this.#byKey.has(partNameKey(name))) this.#byKey.set(partNameKey(name), name);
	}
	/** The item holding a part (with or without a leading slash), if present. */
	find(partName: string): string | undefined {
		return this.#byKey.get(partNameKey(partName));
	}
}

/** Root relationship types to a main part: Office, Strict Office and Visio ([MS-VSDX] 2.1). */
export const MAIN_PART_RELATIONSHIPS: ReadonlySet<string> = new Set([
	RELATIONSHIP_TYPES.officeDocument,
	'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
	'http://schemas.microsoft.com/visio/2010/relationships/document',
]);

/**
 * The internal relationships of a part, with each target resolved to a part name; with
 * `external`, the external ones too (with an empty target).
 */
export async function readPartRelationships(
	reader: VbaPackageReader,
	index: PackageNameIndex,
	partName: string,
	external = false,
): Promise<{ relationship: Relationship; target: string }[]> {
	const relsItem = index.find(relationshipsPartFor(partName));
	const xml = relsItem ? await reader.text(relsItem) : undefined;
	const out: { relationship: Relationship; target: string }[] = [];
	for (const relationship of parseRelationships(xml).values())
		if (relationship.mode === 'Internal')
			out.push({ relationship, target: resolvePartPath(partName, relationship.target) });
		else if (external) out.push({ relationship, target: '' });
	return out;
}

/** Most projects whose related parts are read; [MS-OFFMACRO2] allows one. */
const MAX_PROJECTS = 16;

/** The root relationships to a main part, each with the part it names when that part is present. */
async function mainPartRelationships(
	reader: VbaPackageReader,
	index: PackageNameIndex,
): Promise<{ part: string | undefined }[]> {
	return (await readPartRelationships(reader, index, '', true))
		.filter(({ relationship }) => MAIN_PART_RELATIONSHIPS.has(relationship.type))
		.map(({ target }) => ({ part: target ? index.find(target) : undefined }));
}

/**
 * The main part of a package: the target of its one `officeDocument` (or Visio `document`)
 * relationship, when that relationship is internal and the part is present. A package with no such
 * relationship, more than one, or one to an absent or external part has none, so nothing in it is
 * macro-enabled.
 */
export async function findMainPart(
	reader: VbaPackageReader,
	index: PackageNameIndex,
): Promise<string | undefined> {
	const mains = await mainPartRelationships(reader, index);
	return mains.length === 1 ? mains[0]!.part : undefined;
}

export async function readContentTypes(reader: VbaPackageReader): Promise<ContentTypes> {
	const item = new PackageNameIndex(reader.names).find('[Content_Types].xml');
	return parseContentTypes(item ? await reader.text(item) : undefined);
}

/**
 * Reads the macros of a package: its VBA project, the parts related to it and what to trust.
 * `loadedPart` is the main part the product actually loaded (`xl/workbook.xml` when a loader falls
 * back to it); its macros are trusted only when it is the package's main part, so a save never
 * keeps a project on the strength of another part's content type.
 */
export async function inspectVbaPackage(
	reader: VbaPackageReader,
	loadedPart?: string,
): Promise<VbaPackageInfo> {
	return inspectPackage(reader, loadedPart, false);
}

/** Only the BIFF12 converter can accept the binary workbook main type. The XML
 * loaders and package editor must continue to require their own main types. */
export function inspectBinaryWorkbookVba(reader: VbaPackageReader, loadedPart: string) {
	return inspectPackage(reader, loadedPart, true);
}

async function inspectPackage(
	reader: VbaPackageReader,
	loadedPart: string | undefined,
	binaryWorkbook: boolean,
): Promise<VbaPackageInfo> {
	const index = new PackageNameIndex(reader.names);
	const types = await readContentTypes(reader);
	let malformed = false;
	let mains: { part: string | undefined }[] = [];
	try {
		mains = await mainPartRelationships(reader, index);
	} catch {
		malformed = true;
	}
	const packageMain = mains.length === 1 ? mains[0]!.part : undefined;
	const mainPart = loadedPart === undefined ? packageMain : index.find(loadedPart);
	const isPackageMain =
		mainPart !== undefined &&
		packageMain !== undefined &&
		partNameKey(mainPart) === partNameKey(packageMain);
	const mainContentType = mainPart ? contentTypeForPart(types, mainPart) : undefined;
	const main = binaryWorkbook
		? contentTypeKey(mainContentType ?? '') ===
			'application/vnd.ms-excel.sheet.binary.macroenabled.main'
			? ({ product: 'excel', kind: 'document', macroEnabled: true } as const)
			: undefined
		: officeMainType(mainContentType);
	// Relationships that do not parse make the macros untrusted rather than the load fail.
	const relationshipsOf = async (part: string) => {
		try {
			return await readPartRelationships(reader, index, part, true);
		} catch {
			malformed = true;
			return [];
		}
	};
	const projects: { id: string; item: string }[] = [];
	const macroSheetParts: string[] = [];
	let unresolved = 0;
	let missingRelated = false;
	for (const { relationship, target } of mainPart ? await relationshipsOf(mainPart) : []) {
		const item = target ? index.find(target) : undefined;
		if (relationship.type === VBA_RELATIONSHIP_TYPES.vbaProject) {
			if (item) projects.push({ id: relationship.id, item });
			else unresolved++;
		} else if (isMacroSheetRelationship(relationship.type)) {
			if (item) macroSheetParts.push(item);
			else missingRelated = true;
		}
	}
	// Projects another main part relates: Office may open that part, and run them, instead.
	let foreignProjects = 0;
	if (!isPackageMain && mains.length > MAX_PROJECTS) foreignProjects = 1;
	else if (!isPackageMain)
		for (const { part } of mains)
			if (part && part !== mainPart)
				for (const { relationship } of await relationshipsOf(part))
					if (relationship.type === VBA_RELATIONSHIP_TYPES.vbaProject) foreignProjects++;
	const project = projects[0];
	const dataParts: string[] = [];
	const signatureParts: string[] = [];
	// Every project's signatures and data, so a removal leaves none of them behind.
	for (const { item: projectItem } of projects.slice(0, MAX_PROJECTS))
		for (const { relationship, target } of await relationshipsOf(projectItem)) {
			const item = target ? index.find(target) : undefined;
			if (!item) {
				if (
					relationship.type === VBA_RELATIONSHIP_TYPES.wordVbaData ||
					isVbaSignatureRelationship(relationship.type)
				)
					missingRelated = true;
				continue;
			}
			if (relationship.type === VBA_RELATIONSHIP_TYPES.wordVbaData) dataParts.push(item);
			else if (isVbaSignatureRelationship(relationship.type)) signatureParts.push(item);
		}
	const referenced = new Set(projects.map(({ item }) => item));
	const unreferencedProjects = reader.names.filter(
		(name) =>
			!referenced.has(name) &&
			(isVbaProjectPartName(name) || isVbaProjectType(contentTypeForPart(types, name))),
	);
	const macroEnabled = isPackageMain && main?.macroEnabled === true;
	const hasMacros =
		missingRelated ||
		projects.length > 0 ||
		macroSheetParts.length > 0 ||
		unreferencedProjects.length > 0 ||
		unresolved > 0 ||
		foreignProjects > 0;
	const suspicion: VbaSuspicion[] = [];
	if (hasMacros && !isPackageMain) suspicion.push('main-part-mismatch');
	if (hasMacros && !macroEnabled) suspicion.push('not-macro-enabled');
	if (unreferencedProjects.length) suspicion.push('unreferenced-project');
	if (projects.length > 1) suspicion.push('multiple-projects');
	if (unresolved) suspicion.push('unresolved-project');
	if (missingRelated) suspicion.push('unresolved-macro-part');
	if (malformed) suspicion.push('malformed-relationships');
	const trusted =
		project !== undefined && macroEnabled && projects.length === 1 && !unresolved && !malformed;
	return {
		hasProject: project !== undefined,
		...(project ? { partName: project.item, projectRelationshipId: project.id } : {}),
		macroEnabled,
		trusted,
		macroSheets: macroSheetParts.length > 0,
		...(main ? { kind: main.kind, product: main.product } : {}),
		...(mainPart ? { mainPart } : {}),
		isPackageMain,
		...(mainContentType ? { mainContentType } : {}),
		signed: signatureParts.length > 0,
		suspicious: suspicion.length > 0,
		suspicion,
		relatedParts: [...dataParts, ...signatureParts],
		dataParts,
		signatureParts,
		macroSheetParts,
		unreferencedProjects,
		hasMacros,
	};
}

/** The plain descriptor a model keeps, or undefined for a package without any macros. */
export function vbaDescriptor(info: VbaPackageInfo): VbaDescriptor | undefined {
	if (!info.hasMacros) return undefined;
	return Object.freeze({
		hasProject: info.hasProject,
		...(info.partName ? { partName: info.partName } : {}),
		macroEnabled: info.macroEnabled,
		trusted: info.trusted,
		macroSheets: info.macroSheets,
		...(info.kind ? { kind: info.kind } : {}),
		signed: info.signed,
		suspicious: info.suspicious,
		suspicion: Object.freeze([...info.suspicion]),
		relatedParts: Object.freeze([...info.relatedParts]),
	});
}

export { mapPackageReader, zipPackageReader } from './vba-reader';
