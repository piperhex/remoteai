// The binary main part and its relationships cannot be carried into a SpreadsheetML package.
// Project only the VBA project and its signature parts onto the XML writer's source graph.
import { buildContentTypesXml } from '../../opc/content-types';
import { RELATIONSHIP_TYPES } from '../../opc/relationship-types';
import {
	buildRelationshipsXml,
	relationshipsPartFor,
	type RelationshipInput,
} from '../../opc/relationships';
import {
	inspectBinaryWorkbookVba,
	inspectVbaPackage,
	mapPackageReader,
	vbaDescriptor,
} from '../../opc/vba-part';
import {
	VBA_CONTENT_TYPES,
	VBA_RELATIONSHIP_TYPES,
	contentTypeKey,
} from '../../opc/vba-content-types';
import { NS } from '../../xml/index';
import type { Workbook } from '../model';
import { CONTENT_TYPES, type SourceIndex } from '../read/package';
import { escapeAttr } from '../write/xml-out';
import { attachProjectSource } from '../vba-source';

const BOOK = 'xl/workbook.xml';
const PROJECT = 'xl/vbaProject.bin';
const SIGNATURES = [
	'vbaProjectSignature',
	'vbaProjectSignatureAgile',
	'vbaProjectSignatureV3',
] as const;

export async function retainBinaryProject(
	workbook: Workbook,
	source: SourceIndex,
	main: string,
	codeName: string | undefined,
): Promise<void> {
	const info = await inspectBinaryWorkbookVba(mapPackageReader(source.parts), main);
	if (!info.hasMacros) return;
	const part = info.partName;
	const bytes = part ? source.bytes(part) : undefined;
	if (
		!info.trusted ||
		info.suspicious ||
		!part ||
		!bytes?.length ||
		contentTypeKey(source.contentType(part) ?? '') !== contentTypeKey(VBA_CONTENT_TYPES.vbaProject)
	) {
		// Keep the loss visible to save hosts even though no binary project is projected.
		const refused = vbaDescriptor({
			...info,
			trusted: false,
			suspicious: true,
			macroEnabled: false,
		});
		if (refused) workbook.vba = refused;
		workbook.warnings.push(
			'The VBA project could not be safely carried into the converted workbook. Keep the original .xlsb file.',
		);
		return;
	}

	const retained = new Map<(typeof SIGNATURES)[number], Uint8Array>();
	for (const rel of source.rels(part).values()) {
		const key = SIGNATURES.find((k) => VBA_RELATIONSHIP_TYPES[k] === rel.type);
		const target = source.target(part, rel);
		if (!key || !target || !info.signatureParts.includes(target)) continue;
		const signature = source.bytes(target);
		if (
			!signature?.length ||
			retained.has(key) ||
			contentTypeKey(source.contentType(target) ?? '') !== contentTypeKey(VBA_CONTENT_TYPES[key])
		)
			continue;
		retained.set(key, signature);
	}
	if (retained.size !== info.signatureParts.length) {
		workbook.requiresMacroCopy = true;
		workbook.warnings.push(
			'Some VBA signatures could not be copied. Keep the original .xlsb file.',
		);
	}
	await projectWorkbookVba(workbook, bytes, codeName, retained);
}

/** Build the same minimal SpreadsheetML source graph for both binary workbook formats. */
export async function projectWorkbookVba(
	workbook: Workbook,
	bytes: Uint8Array,
	codeName: string | undefined,
	retained: ReadonlyMap<(typeof SIGNATURES)[number], Uint8Array> = new Map(),
): Promise<void> {
	const parts = new Map<string, Uint8Array>([[PROJECT, bytes]]);
	const overrides = new Map<string, string>([
		[`/${BOOK}`, CONTENT_TYPES.workbookMacro],
		[`/${PROJECT}`, VBA_CONTENT_TYPES.vbaProject],
	]);
	const encoder = new TextEncoder();
	const relationships = (owner: string, entries: Map<string, RelationshipInput>) => {
		if (entries.size)
			parts.set(relationshipsPartFor(owner), encoder.encode(buildRelationshipsXml(entries)));
	};
	const link = (type: string, target: string): RelationshipInput => ({
		type,
		target,
		mode: 'Internal',
	});
	relationships('', new Map([['rId1', link(RELATIONSHIP_TYPES.officeDocument, BOOK)]]));
	relationships(BOOK, new Map([['rId1', link(RELATIONSHIP_TYPES.vbaProject, 'vbaProject.bin')]]));
	const signatures = new Map<string, RelationshipInput>();
	for (const [key, signature] of retained) {
		const path = `xl/${key}.bin`;
		parts.set(path, signature);
		overrides.set(`/${path}`, VBA_CONTENT_TYPES[key]);
		signatures.set(`rId${signatures.size + 1}`, link(VBA_RELATIONSHIP_TYPES[key], `${key}.bin`));
	}
	relationships(PROJECT, signatures);
	const properties = codeName ? `<workbookPr codeName="${escapeAttr(codeName)}"/>` : '';
	parts.set(BOOK, encoder.encode(`<workbook xmlns="${NS.x}">${properties}</workbook>`));
	parts.set(
		'[Content_Types].xml',
		encoder.encode(
			buildContentTypesXml({
				defaults: new Map([
					['rels', CONTENT_TYPES.rels],
					['xml', CONTENT_TYPES.xml],
				]),
				overrides,
			}),
		),
	);
	const descriptor = vbaDescriptor(await inspectVbaPackage(mapPackageReader(parts), BOOK));
	if (!descriptor?.trusted || descriptor.suspicious || descriptor.signed !== retained.size > 0)
		throw new Error('The converted workbook could not carry its VBA project.');
	workbook.source = { parts };
	workbook.vba = descriptor;
	attachProjectSource(workbook);
}
