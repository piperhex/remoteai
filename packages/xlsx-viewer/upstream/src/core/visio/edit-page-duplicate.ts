import { allocatePartName, relativePartTarget } from '../opc/clone-part-graph';
import { ownsRelationshipTarget } from '../opc/part-ownership';
import { relationshipsPartFor, resolvePartPath } from '../opc/relationships';
import { NS, buildXml } from '../xml/index';
import type { VisioPageParts } from './edit-page-create';
import { renameVisioPage } from './edit-page-rename';
import { operationMemory } from './memory-budget';
import type { VisioPackage } from './package';
import { decodePath, fail, type VisioPackageLimits } from './package-common';
import { visioXml } from './parts';
import { attribute, child } from './sheet';
import { inspectXml } from './xml-validation';

interface PageCopyContext {
	pkg: VisioPackage;
	parts: Map<string, Uint8Array>;
	pages: Element;
	state: VisioPageParts;
	added: Set<string>;
	limits: VisioPackageLimits;
	check: () => void;
}

const pathKey = (path: string) => decodePath(path).toLowerCase();

/** A page copy can itself be copied again within a batch. Charge each new XML tree. */
function copyRoot(ctx: PageCopyContext, root: Element): Element {
	const { limits, check } = ctx;
	const xml = buildXml(root);
	inspectXml(xml, limits, check, 'utf-8', operationMemory(limits, xml.length));
	return (root.ownerDocument!.cloneNode(true) as Document).documentElement;
}

/** Keep each relationship id in the copied part. Masters and pictures stay shared. Embedded
 * objects, charts and their owned parts get independent copies, including any back references. */
async function copyPageRelationships(ctx: PageCopyContext, source: string, target: string) {
	const { pkg, parts, state, added, limits, check } = ctx;
	const { dirty, paths, types } = state;
	const copies = new Map([[source, target]]);
	const overrides = new Map<string, Element>();
	for (const node of Array.from(types.childNodes)) {
		if (node.nodeType !== 1) continue;
		const name = (node as Element).getAttribute('PartName');
		if (name?.startsWith('/')) overrides.set(pathKey(name.slice(1)), node as Element);
	}
	const actual = new Map(
		[...parts.keys(), ...dirty.keys()].map((path) => [decodePath(path), path]),
	);
	let total = 0;
	for (const data of parts.values()) total += data.byteLength;

	function copyPart(path: string): string {
		check();
		const root = dirty.get(path);
		const data = parts.get(path);
		if (!root && !data) fail('INVALID_RELATIONSHIP', 'Missing part on the page being copied.');
		let name: string;
		do {
			check();
			name = allocatePartName(paths, path, pathKey);
		} while (paths.has(pathKey(relationshipsPartFor(name))));
		copies.set(path, name);
		if (root) dirty.set(name, copyRoot(ctx, root));
		else if (data) {
			total += data.byteLength;
			if (total > limits.maxTotalBytes) fail('LIMIT_TOTAL', 'Page copy exceeds the package limit.');
			// Edit transactions replace part buffers. A subsequent edit cannot mutate this source.
			parts.set(name, data);
			added.add(name);
		}
		const override = overrides.get(pathKey(path));
		if (override) {
			const copy = override.cloneNode(true) as Element;
			copy.setAttribute('PartName', '/' + name);
			types.appendChild(copy);
		}
		return name;
	}

	// Map iteration visits newly discovered parts, so a cyclic graph is walked just once.
	for (const [from, to] of copies) {
		check();
		if (parts.size > limits.maxEntries || copies.size > limits.maxEntries)
			fail('LIMIT_ENTRIES', 'Page copy exceeds the package entry limit.');
		const rels = relationshipsPartFor(from);
		if (!dirty.has(rels) && !parts.has(rels)) continue;
		const original = dirty.get(rels) ?? (await pkg.readXml(rels, 'Relationships'));
		const root = copyRoot(ctx, original);
		const resolved = dirty.has(rels) ? undefined : await pkg.relationships(from);
		for (const item of Array.from(root.childNodes)) {
			check();
			if (item.nodeType !== 1) continue;
			const node = item as Element;
			if (node.getAttribute('TargetMode') === 'External') continue;
			const id = node.getAttribute('Id')!;
			const type = node.getAttribute('Type')!;
			const raw = node.getAttribute('Target')!;
			const path =
				resolved?.get(id)?.target ?? actual.get(resolvePartPath(decodePath(from), decodePath(raw)));
			if (!path) fail('INVALID_RELATIONSHIP', 'The page references a missing part.');
			const owned = ownsRelationshipTarget(from, { id, type, target: raw, mode: 'Internal' });
			const destination = copies.get(path) ?? (owned ? copyPart(path) : path);
			node.setAttribute('Target', relativePartTarget(to, destination));
		}
		const output = relationshipsPartFor(to);
		paths.add(pathKey(output));
		dirty.set(output, root);
	}
}

/** Shape ids and Sheet.N formulas are page-local. Preserve the whole tree, including groups,
 * Connects, layers, sections, fallback XML and background settings. */
export async function duplicateVisioPage(
	ctx: PageCopyContext,
	after: Element,
	allocated: Element,
	name: string,
): Promise<void> {
	const { pkg, pages, state, check } = ctx;
	const { pagePaths, dirty, pagesPart } = state;
	const id = attribute(allocated, 'ID')!;
	const source = pagePaths.get(attribute(after, 'ID')!)!;
	const target = pagePaths.get(id)!;
	const original = dirty.get(source) ?? (await visioXml(pkg, source, 'PageContents'));
	const contents = copyRoot(ctx, original);
	for (const node of Array.from(contents.getElementsByTagNameNS(contents.namespaceURI, 'Shape'))) {
		check();
		node.removeAttribute('UniqueID');
	}
	const page = after.cloneNode(true) as Element;
	if (!attribute(page, 'Name') && !attribute(page, 'NameU'))
		page.setAttribute('Name', `Page ${attribute(after, 'ID')}`);
	page.setAttribute('ID', id);
	page.removeAttribute('UniqueID');
	const relId = child(allocated, 'Rel')!.getAttributeNS(NS.r, 'id')!;
	child(page, 'Rel')!.setAttributeNS(NS.r, 'r:id', relId);
	pages.insertBefore(page, after.nextSibling);
	dirty.set(target, contents);
	await copyPageRelationships(ctx, source, target);
	await renameVisioPage(pkg, pagesPart, pages, pagePaths, dirty, id, name, check, contents);
}
