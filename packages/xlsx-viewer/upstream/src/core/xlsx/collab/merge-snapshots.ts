import * as Y from 'yjs';
import { LEFT_OUT_MESSAGE } from '../../collab/refusal';
import { decodeXmlPartText } from '../../xml/decode';
import { mergeXmlThreeWay } from '../../xml/merge-three-way';
import type { PartMergeInput, PartMergeResult } from '../../opc/merge-snapshots';
import { mergeSnapshotMaps, mergeSnapshotValue, snapshotEqual } from '../../collab/merge-values';
import {
	mergeOpcSnapshots,
	unchangedBranch,
	type SnapshotMergeResult,
} from '../../opc/merge-snapshots';
import { readShownVba } from '../../opc/vba-sign';
import { copyProjectBindings, requiresMacroCopy } from '../document-modules';
import { rememberProjectSource } from '../vba-source';
import { loadXlsx } from '../read/load';
import { readZipPackage, SourceIndex } from '../read/package';
import { saveXlsx } from '../write/save';
import { readSharedWorkbook, writeSharedWorkbook } from './adapter';
import { mergeCell } from './merge-cell';
import { mergeNotes } from './merge-notes';
import {
	applyWorkbookResidual,
	stripFormulaCaches,
	unsupportedSourceChanges,
	workbookResidual,
} from './merge-residual';
import { BOOK } from './schema';

const detached = 'The merge would detach Excel macro content.';

/** Even when there are no concurrent edits, unchanged VBA bytes can have lost
 * their host sheet. Check the revision against the original module bindings. */
async function checkBindings(base: Uint8Array, revision: Uint8Array): Promise<string | undefined> {
	const [original, changed] = await Promise.all([loadXlsx(base), loadXlsx(revision)]);
	if (requiresMacroCopy(original) || requiresMacroCopy(changed)) return detached;
	copyProjectBindings(original, changed);
	return requiresMacroCopy(changed) ? detached : undefined;
}

/** Preserve the workbook XML used as the writer's template. Window and revision settings
 * live only there, and choosing one branch for the entire part loses independent changes. */
function mergeWorkbookPart(part: PartMergeInput): PartMergeResult {
	if (!part.base || !part.local || !part.remote)
		return { status: 'unresolved', issues: ['The workbook part was removed or replaced.'] };
	const result = mergeXmlThreeWay(
		decodeXmlPartText(part.base, true),
		decodeXmlPartText(part.local, true),
		decodeXmlPartText(part.remote, true),
		{
			keyElement(element, parent) {
				if (parent.localName === 'sheets' && element.localName === 'sheet')
					return element.getAttribute('sheetId') ?? undefined;
				if (parent.localName === 'definedNames' && element.localName === 'definedName')
					return JSON.stringify([
						element.getAttribute('localSheetId'),
						element.getAttribute('name'),
					]);
				if (element.localName === 'ext') return element.getAttribute('uri') ?? undefined;
				return undefined;
			},
			allowPositional: (parent) => parent.localName === 'bookViews',
		},
	);
	return result.status === 'merged'
		? { status: 'merged', bytes: new TextEncoder().encode(result.xml) }
		: result;
}

/**
 * Reconciles saved XLSX files by logical sheet/cell/style identity using a common Yjs baseline.
 * This is a three-way merge of snapshots, not recovery of missing collaboration operations.
 * Arrays outside the stable mapping and changes to the same field remain unresolved.
 */
export async function mergeWorkbookSnapshots(
	base: Uint8Array,
	local: Uint8Array,
	remote: Uint8Array,
): Promise<SnapshotMergeResult> {
	const docs: Y.Doc[] = [];
	try {
		const existing = await unchangedBranch(base, local, remote, checkBindings);
		if (existing) return existing;
		const books = await Promise.all([base, local, remote].map((bytes) => loadXlsx(bytes)));
		const baseline = books[0]!,
			left = books[1]!,
			right = books[2]!;
		const issues = unsupportedSourceChanges(books);
		if (
			!snapshotEqual(baseline.styles[0], left.styles[0]) ||
			!snapshotEqual(baseline.styles[0], right.styles[0])
		)
			issues.push('Changing the default workbook style cannot be reconciled from saved snapshots.');
		const seed = new Y.Doc();
		docs.push(seed);
		writeSharedWorkbook(seed, baseline);
		const localDoc = new Y.Doc(),
			remoteDoc = new Y.Doc();
		docs.push(localDoc, remoteDoc);
		for (const doc of [localDoc, remoteDoc]) Y.applyUpdate(doc, Y.encodeStateAsUpdate(seed));
		writeSharedWorkbook(localDoc, left);
		writeSharedWorkbook(remoteDoc, right);
		const residue = mergeSnapshotValue(
			workbookResidual(baseline, seed),
			workbookResidual(left, localDoc),
			workbookResidual(right, remoteDoc),
			'workbook',
			issues,
			mergeNotes,
		) as ReturnType<typeof workbookResidual>;
		const formulas = [seed, localDoc, remoteDoc].map(stripFormulaCaches).some(Boolean);
		// Workbook settings are reconciled with the residual, where save stamps are not edits.
		const maps = [...seed.share.keys()].filter((key) => key !== BOOK);
		const merged = mergeSnapshotMaps(seed, localDoc, remoteDoc, maps, mergeCell);
		docs.push(merged.doc);
		issues.push(...merged.issues);
		if (issues.length) return { status: 'unresolved', issues };
		const mainParts = new Set<string>();
		const paths = new Set(
			books.flatMap((book) => {
				const source = book.source && new SourceIndex(book.source.parts);
				const main = source?.workbookPart();
				if (main) mainParts.add(main);
				return [...(source?.parts.keys() ?? [])].filter((path) => {
					const type = source?.contentType(path) ?? '';
					return (
						path === main ||
						/spreadsheetml\.(?:worksheet|styles|sharedStrings|comments|table|drawing|chart)\+xml$/u.test(
							type,
						)
					);
				});
			}),
		);
		if (mainParts.size !== 1)
			return { status: 'unresolved', issues: ['The workbook main part changed location.'] };
		const opaque = await mergeOpcSnapshots(base, local, remote, {
			mergePart(part) {
				if (mainParts.has(part.path)) return mergeWorkbookPart(part);
				if (paths.has(part.path) && part.local && part.remote)
					return { status: 'merged', bytes: part.remote };
				return {
					status: 'unresolved',
					issues: [`Unmapped package part changed concurrently: ${part.path}.`],
				};
			},
		});
		if (opaque.status === 'unresolved') return opaque;
		const workbook = readSharedWorkbook(merged.doc, baseline);
		if (workbook.warnings.includes(LEFT_OUT_MESSAGE))
			return { status: 'unresolved', issues: ['Some workbook edits could not be represented.'] };
		applyWorkbookResidual(workbook, merged.doc, residue);
		for (const key of ['modified', 'lastModifiedBy'] as const) {
			const value = right.properties[key];
			if (value === undefined) delete workbook.properties[key];
			else workbook.properties[key] = value;
		}
		const { parts, archive } = await readZipPackage(opaque.bytes);
		workbook.source = archive ? { parts, archive } : { parts };
		const reserved = new Set(books.flatMap((book) => book.source?.preservedSlicerCacheIds ?? []));
		if (reserved.size) workbook.source.preservedSlicerCacheIds = [...reserved];
		// The macros are described from the merged package, whose parts the save writes, never from
		// the snapshot the model's residual came from; and a project is trusted only when that
		// snapshot trusted it too, so a merge never makes runnable what neither side declared.
		const source = new SourceIndex(parts);
		const book = source.workbookPart();
		const { vba } = book
			? await readShownVba(
					{
						mainPart: book,
						mainType: source.contentType(book),
						declaredTypes: [
							...source.contentTypes.defaults.values(),
							...source.contentTypes.overrides.values(),
						],
						relationships: source.rels(book).values(),
						root: source.rels('').values(),
						names: parts.keys(),
					},
					(opc) => opc.mapPackageReader(parts),
					'workbook',
				)
			: {};
		if (!vba) delete workbook.vba;
		else if (!vba.trusted || !workbook.vba?.trusted) workbook.vba = { ...vba, trusted: false };
		else workbook.vba = vba;
		rememberProjectSource(workbook, source);
		if (formulas) {
			const { restoreStoredResults } = await import('./merge-formulas');
			restoreStoredResults(
				workbook,
				merged.doc,
				[
					[baseline, seed],
					[left, localDoc],
					[right, remoteDoc],
				],
				issues,
			);
			if (issues.length) return { status: 'unresolved', issues };
			workbook.valuesStale = true;
			workbook.fullCalcOnLoad = true;
		}
		if (requiresMacroCopy(workbook)) return { status: 'unresolved', issues: [detached] };
		const bytes = await saveXlsx(workbook);
		if (books.some((book) => book.vba || book.hasCustomRibbon || book.format !== 'xlsx')) {
			const { preservedOfficeExtension } = await import('../../opc/vba-edit-apply');
			await preservedOfficeExtension(opaque.bytes, bytes);
		}
		return { status: 'merged', bytes };
	} catch {
		return {
			status: 'unresolved',
			issues: ['The XLSX snapshots could not be safely parsed or combined.'],
		};
	} finally {
		for (const doc of docs) doc.destroy();
	}
}
