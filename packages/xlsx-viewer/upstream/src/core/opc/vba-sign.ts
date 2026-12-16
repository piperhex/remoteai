/**
 * The cheap tests a loader makes before it loads the VBA inspection (`ooxml-core/opc/vba`), kept
 * apart from the tables of `vba-content-types` so a product's eager code carries only these.
 */
import type { VbaDescriptor, VbaPackageReader } from './vba-part';
import type { EditVbaInZipOptions, VbaLoad } from './vba-product';
import type JSZip from 'jszip';

/** Whether a ZIP item or part name is named like a VBA project part (`.../vbaProject.bin`). */
export const isVbaProjectPartName = (name: string): boolean =>
	/(?:^|\/)vbaProject\.bin$/i.test(name);

export const VBA_PROJECT_TYPE = 'application/vnd.ms-office.vbaProject';

/** Accept Buffer and typed arrays from other windows, without coercing array-like values. */
export const isVbaBuffer = (value: unknown): value is Uint8Array =>
	ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === '[object Uint8Array]';

/** Capture the chosen container and removal/replacement policy before a lazy
 * import or a queued save. Buffer.slice() would share the caller's storage. */
export function captureVbaOptions<
	T extends {
		vbaProject?: Uint8Array | null | undefined;
		wordVbaData?: Uint8Array | string | undefined;
	},
>(options: T): T {
	const copy = { ...options };
	if (copy.vbaProject != null) {
		if (!isVbaBuffer(copy.vbaProject) || !copy.vbaProject.byteLength)
			throw new TypeError('Supply nonempty VBA project bytes, or null to remove the project.');
		copy.vbaProject = new Uint8Array(copy.vbaProject);
	}
	if (copy.wordVbaData !== undefined && typeof copy.wordVbaData !== 'string') {
		if (!isVbaBuffer(copy.wordVbaData))
			throw new TypeError('Supply Word VBA data as bytes or text.');
		copy.wordVbaData = new Uint8Array(copy.wordVbaData);
	}
	return copy;
}

/** A content type can identify an orphaned project even under a custom name.
 * It is a reason to inspect the package, never a reason to run the project. */
export function declaresVbaProject(types: Iterable<string>): boolean {
	for (const type of types) if (isVbaProjectType(type)) return true;
	return false;
}

export function isVbaProjectType(type: string | undefined): boolean {
	return type !== undefined && contentTypeKey(type) === contentTypeKey(VBA_PROJECT_TYPE);
}

/**
 * Whether a main-part content type may be macro-enabled: every Office macro-enabled type, and none
 * of the macro-free ones, contains `macroEnabled`. `isMacroEnabledMainType` gives the exact answer.
 */
export const mayBeMacroEnabledType = (contentType: string | undefined): boolean =>
	contentType !== undefined && /macroenabled/i.test(contentType);

/**
 * A main content type as Office compares it: ASCII case-insensitive and nothing more. Office
 * refuses a main type with parameters or surrounding white space, so neither is stripped here and
 * such a type matches no known main type (and is never macro-enabled).
 */
export const contentTypeKey = (contentType: string): string =>
	contentType.replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));

/** Whether a relationship type relates a VBA project or an Excel 4.0 macro sheet, in any mode. */
export const isMacroRelationshipType = (type: string): boolean =>
	/\/(?:vbaProject|xl(?:Intl)?Macrosheet)$/.test(type);

/**
 * Whether a save must not keep the package's project as it is: a project related (or a project
 * relationship left unresolved) that the package does not trust, or macros in a package whose main
 * part is not the part the product loaded. Word and PowerPoint remove it on every save, Visio
 * refuses to edit the drawing until it is removed. A stray project part nothing relates to is
 * inert and kept, like any other unknown part.
 */
export const hasUntrustedVbaProject = (vba: VbaDescriptor | undefined): boolean =>
	!!vba &&
	!vba.trusted &&
	(vba.hasProject ||
		vba.suspicion.includes('unresolved-project') ||
		vba.suspicion.includes('main-part-mismatch'));

/** Root relationship types to a main part: Office, Strict Office and Visio. */
const MAIN_RELATIONSHIPS: readonly string[] = [
	'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument',
	'http://purl.oclc.org/ooxml/officeDocument/relationships/officeDocument',
	'http://schemas.microsoft.com/visio/2010/relationships/document',
];

/** What a loader has already read that may show macros, all parsed values. */
export interface VbaSigns {
	/** The main part the loader read. */
	readonly mainPart: string;
	readonly mainType: string | undefined;
	/** The relationships of the main part. */
	readonly relationships: Iterable<{ readonly type: string }>;
	/** The package's root relationships (`_rels/.rels`). */
	readonly root: Iterable<{
		readonly type: string;
		readonly target: string;
		readonly mode?: string;
	}>;
	/** Every item name of the package. */
	readonly names: Iterable<string>;
	readonly declaredTypes?: Iterable<string>;
}

const rootKey = (name: string): string => contentTypeKey(name.replace(/^\/+/u, ''));

/** Whether the root names `mainPart`, internally, as its one main part. */
const isSoleMainPart = (signs: VbaSigns): boolean => {
	const mains = [...signs.root].filter(({ type }) => MAIN_RELATIONSHIPS.includes(type));
	return (
		mains.length === 1 &&
		mains[0]!.mode !== 'External' &&
		rootKey(mains[0]!.target) === rootKey(signs.mainPart)
	);
};

/**
 * Whether a package shows a sign of macros: a macro-enabled main type, a project or macro-sheet
 * relationship from the main part, a part named like a project, or a root that does not name the
 * loaded part as its one main part (another main part may relate a project). The values must be
 * parsed (character references resolved), never a regular expression over XML.
 */
export const showsVba = (signs: VbaSigns): boolean =>
	mayBeMacroEnabledType(signs.mainType) ||
	[...signs.relationships].some((rel) => isMacroRelationshipType(rel.type)) ||
	[...signs.names].some(isVbaProjectPartName) ||
	(!!signs.declaredTypes && declaresVbaProject(signs.declaredTypes)) ||
	!isSoleMainPart(signs);

/**
 * The macros a product load reports (see `readVbaForLoad`) for the main part it loaded, read only
 * when the package {@link showsVba}: only then is `opc/vba` loaded, so a plain file parses and
 * downloads nothing more.
 */
export const readShownVba = async (
	signs: VbaSigns,
	reader: (opc: typeof import('./vba')) => VbaPackageReader,
	noun: string,
): Promise<VbaLoad> => {
	if (!showsVba(signs)) return {};
	const opc = await import('./vba');
	return opc.readVbaForLoad(reader(opc), noun, signs.mainPart);
};

/** `editVbaInZip`, loading `opc/vba` only for a save that changes the project. */
export const editVbaLazily = (
	zip: JSZip,
	project: Uint8Array | null,
	options?: EditVbaInZipOptions,
): Promise<unknown> => import('./vba').then((opc) => opc.editVbaInZip(zip, project, options));
