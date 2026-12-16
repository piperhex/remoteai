import type { EditVsdxResult } from './edit';
import type { VisioGeometryEdit } from './edit-commands';
import { cells, numeric } from './edit-geometry-cells';
import { copy, shapesOf } from './edit-master-add';
import { masterFormatTarget, requireMasterOwner } from './edit-master-target';
import { openEditablePackage, writeEditedPackage } from './edit-package';
import { serializeEditedXml } from './edit-text';
import {
	applyVisioMasterFormat,
	changesMasterSize,
	inheritsMasterSize,
	masterPlainText,
	refreshInheritedCaches,
	releasePlaceholderText,
	snapshotVisioMasterFormat,
	type VisioMasterFormat,
} from './master-format';
import type { VisioPackage } from './package';
import { fail, type VisioPackageLimits } from './package-common';
import { indexedPart, related, visioXml } from './parts';
import { attribute, children } from './sheet';

/**
 * Edit Master on a master of the drawing's Document Stencil: its default text, size, fill, line
 * and text formatting change in the master, and every instance on every page shows the change
 * where it inherits the cell. A resize follows the ordinary geometry and glue transaction,
 * then restores inheritance on just the dimensions supplied by the master.
 */
export interface VisioDocumentMasterEdit {
	type: 'edit-document-master';
	/** The page the edit is made from; the master belongs to the whole drawing. */
	pageId: string;
	masterId: string;
	/** The master's own shape ID. Omit for the top-level shape. */
	shapeId?: string;
	format: VisioMasterFormat;
}

export const isVisioDocumentMasterEdit = (edit: {
	type: string;
}): edit is VisioDocumentMasterEdit => edit.type === 'edit-document-master';

export function snapshotDocumentMasterEdit(edit: VisioDocumentMasterEdit): VisioDocumentMasterEdit {
	if (typeof edit.pageId !== 'string' || !edit.pageId || edit.pageId.length > 256)
		fail('INVALID_EDIT', 'Invalid edit target.');
	if (typeof edit.masterId !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(edit.masterId))
		fail('INVALID_EDIT', 'Master IDs must be canonical unsigned integers.');
	if (
		edit.shapeId !== undefined &&
		(typeof edit.shapeId !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(edit.shapeId))
	)
		fail('INVALID_EDIT', 'Invalid edit target.');
	return {
		type: 'edit-document-master',
		pageId: edit.pageId,
		masterId: edit.masterId,
		...(edit.shapeId !== undefined ? { shapeId: edit.shapeId } : {}),
		format: snapshotVisioMasterFormat(edit.format),
	};
}

/** The instances of `masterId` on a page: top-level shapes that name it, at any depth. */
function instances(root: Element, masterId: string): Element[] {
	const found: Element[] = [];
	const pending = [root];
	while (pending.length) {
		const parent = pending.pop()!;
		for (const shape of shapesOf(parent)) {
			if (attribute(shape, 'Master') === masterId && !shape.hasAttribute('MasterShape'))
				found.push(shape);
			pending.push(shape);
		}
	}
	return found;
}

type Resize = Extract<VisioGeometryEdit, { type: 'resize-shape' }>;

/** Resize against the old master, so dependent caches and glued endpoints see the
 * full change. No intermediate package escapes if any instance cannot follow. */
async function instanceSizes(
	pkg: VisioPackage,
	pages: ReadonlyMap<string, string>,
	edit: VisioDocumentMasterEdit,
	template: Element,
	check: () => void,
) {
	const sizes: Resize[] = [];
	const inherited = new Map<string, string[]>();
	const defaults = cells(template);
	for (const [pageId, path] of pages) {
		check();
		const root = await visioXml(pkg, path, 'PageContents');
		const top = new Set(shapesOf(root));
		for (const instance of instances(root, edit.masterId)) {
			check();
			const width = edit.format.width !== undefined && inheritsMasterSize(instance, 'Width');
			const height = edit.format.height !== undefined && inheritsMasterSize(instance, 'Height');
			if (!width && !height) continue;
			const shapeId = attribute(instance, 'ID');
			if (!shapeId || !top.has(instance))
				fail('UNSUPPORTED_MASTER_EDIT', 'A nested instance cannot follow a master resize.');
			const local = cells(instance);
			const size = (name: string) => {
				const cell = local.get(name);
				return numeric(cell?.hasAttribute('V') ? cell : defaults.get(name));
			};
			const beforeWidth = size('Width'),
				beforeHeight = size('Height');
			const nextWidth = width ? edit.format.width! : beforeWidth;
			const nextHeight = height ? edit.format.height! : beforeHeight;
			if (nextWidth === beforeWidth && nextHeight === beforeHeight) continue;
			sizes.push({ type: 'resize-shape', pageId, shapeId, width: nextWidth, height: nextHeight });
			inherited.set(`${pageId}/${shapeId}`, [
				...(width ? ['Width'] : []),
				...(height ? ['Height'] : []),
			]);
		}
	}
	return { sizes, inherited };
}

export async function editVsdxDocumentMaster(
	pkg: VisioPackage,
	parts: Map<string, Uint8Array>,
	pages: ReadonlyMap<string, string>,
	edit: VisioDocumentMasterEdit,
	limits: VisioPackageLimits,
	maxOutput: number,
	deadline: number,
	check: () => void,
	resize: (sizes: readonly Resize[]) => Promise<EditVsdxResult>,
): Promise<EditVsdxResult> {
	if (!pages.has(edit.pageId)) fail('EDIT_TARGET_NOT_FOUND', 'Page does not exist.');
	const documentPart = await related(pkg, '', 'document');
	if (!documentPart) fail('INVALID_DOCUMENT', 'Missing Visio document part.');
	const mastersPart = await related(pkg, documentPart!, 'masters', false);
	if (!mastersPart) fail('EDIT_TARGET_NOT_FOUND', 'The drawing has no masters.');
	const masters = await visioXml(pkg, mastersPart!, 'Masters');
	const entry = children(masters, 'Master').find((node) => attribute(node, 'ID') === edit.masterId);
	if (!entry) fail('EDIT_TARGET_NOT_FOUND', 'The drawing has no such master.');
	const masterPart = await indexedPart(pkg, mastersPart!, entry!, 'master');
	await requireMasterOwner(pkg, parts, mastersPart, masters, entry, masterPart, check);
	const contents = copy(await visioXml(pkg, masterPart, 'MasterContents'));
	const roots = shapesOf(contents).filter((shape) => attribute(shape, 'Del') !== '1');
	if (roots.length !== 1)
		fail('UNSUPPORTED_MASTER_EDIT', 'Edit Master changes a master with one top-level shape.');
	const document = await visioXml(pkg, documentPart!, 'VisioDocument');
	const target = masterFormatTarget(
		contents,
		document,
		edit.shapeId ?? attribute(roots[0], 'ID') ?? fail('INVALID_EDIT', 'Invalid edit target.'),
		edit.format,
		check,
	);
	const plan = changesMasterSize(edit.format)
		? await instanceSizes(pkg, pages, edit, roots[0]!, check)
		: undefined;
	const releaseText = edit.format.text !== undefined && !masterPlainText(target.shape);
	const { changes, changed } = applyVisioMasterFormat(target.shape, document, edit.format, check);
	if (!changed)
		return {
			bytes: await writeEditedPackage(parts, maxOutput, deadline, check),
			changedParts: [],
			diagnostics: [],
		};
	const resized = plan?.sizes.length ? await resize(plan.sizes) : undefined;
	if (resized) {
		check();
		const next = await openEditablePackage(
			resized.bytes,
			{ ...limits, maxInputBytes: maxOutput, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
			check,
		);
		pkg = next.pkg;
		parts = next.parts;
	}
	const dirty = new Map<string, Element>([[masterPart, contents]]);
	for (const [pageId, path] of pages) {
		check();
		const root = copy(await visioXml(pkg, path, 'PageContents'));
		let touched = false;
		for (const instance of instances(root, edit.masterId)) {
			const dimensions = plan?.inherited.get(`${pageId}/${attribute(instance, 'ID')}`);
			if (dimensions) {
				const local = cells(instance);
				for (const name of dimensions) {
					const cell = local.get(name);
					if (cell) cell.setAttribute('F', 'Inh');
				}
				touched = true;
			}
			const member = target.instance(instance);
			if (!member) continue;
			if (refreshInheritedCaches(member, changes)) touched = true;
			if (releaseText && releasePlaceholderText(member)) touched = true;
		}
		if (touched) dirty.set(path, root);
	}
	let nodes = 0;
	for (const [name, xml] of dirty) {
		const serialized = serializeEditedXml(xml, limits, check);
		nodes += serialized.nodes;
		if (nodes > limits.maxTotalXmlNodes)
			fail('LIMIT_XML_TOTAL', 'Edited XML node total exceeds limit.');
		parts.set(name, serialized.bytes);
	}
	const bytes = await writeEditedPackage(parts, maxOutput, deadline, check);
	const verified = await openEditablePackage(
		bytes,
		{ ...limits, maxInputBytes: maxOutput, maxRuntimeMs: Math.max(1, deadline - Date.now()) },
		check,
	);
	await visioXml(verified.pkg, masterPart, 'MasterContents');
	check();
	return {
		bytes,
		changedParts: [...new Set([...(resized?.changedParts ?? []), ...dirty.keys()])],
		diagnostics: resized?.diagnostics ?? [],
	};
}
