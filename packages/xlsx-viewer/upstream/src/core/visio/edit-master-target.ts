import { relationshipsPartFor } from '../opc/relationships';
import { relAttr } from '../xml/index';
import { shapesOf } from './edit-master-add';
import { masterShapes } from './edit-master-index';
import { assertShapeLocks } from './edit-style-admission';
import { changesMasterSize, type VisioMasterFormat } from './master-format';
import type { VisioPackage } from './package';
import { fail } from './package-common';
import { attribute, child, children } from './sheet';

const MASTER_RELATIONSHIP = 'http://schemas.microsoft.com/visio/2010/relationships/master';
const PAGE_RELATIONSHIP = 'http://schemas.microsoft.com/visio/2010/relationships/page';

/** Two entries can share a relationship id, or separate relationships can
 * point at the same master. Neither permits changing just the selected one. */
export async function requireMasterOwner(
	pkg: VisioPackage,
	parts: ReadonlyMap<string, Uint8Array>,
	index: string,
	masters: Element,
	entry: Element,
	path: string,
	check: () => void,
): Promise<void> {
	const id = relAttr(child(entry, 'Rel'), 'id');
	for (const other of [...children(masters, 'Master'), ...children(masters, 'MasterShortcut')]) {
		if (other === entry) continue;
		if (
			relAttr(child(other, 'Rel'), 'id') === id ||
			(other.localName === 'Master' && attribute(other, 'ID') === attribute(entry, 'ID'))
		)
			fail('UNSUPPORTED_EDIT_PACKAGE', 'Another master entry uses this master part.');
	}
	const pages = new Set<string>();
	const users: { source: string; type: string }[] = [];
	for (const source of ['', ...parts.keys()]) {
		check();
		if (!parts.has(relationshipsPartFor(source))) continue;
		for (const rel of (await pkg.relationships(source)).values()) {
			if (rel.mode === 'External') continue;
			if (rel.type === PAGE_RELATIONSHIP) pages.add(rel.target);
			if (rel.target !== path || (source === index && rel.id === id)) continue;
			users.push({ source, type: rel.type });
		}
	}
	// A page's master relationship records that its instances use the master; Visio
	// writes one for every page with an instance, and the edit updates those instances.
	for (const user of users)
		if (user.type !== MASTER_RELATIONSHIP || !pages.has(user.source))
			fail('UNSUPPORTED_EDIT_PACKAGE', 'Another part uses this master part.');
}

function unsupported(): never {
	fail('UNSUPPORTED_MASTER_EDIT', 'The master contains an unsupported or ambiguous member.');
}

/** MasterShape values name master shape IDs. Local IDs on a page belong
 * to a different namespace, and nested instances start their own scope. */
export function masterFormatTarget(
	contents: Element,
	document: Element,
	shapeId: string,
	format: VisioMasterFormat,
	check: () => void,
) {
	const matches = masterShapes(contents).filter((node) => attribute(node, 'ID') === shapeId);
	if (matches.length !== 1) unsupported();
	const shape = matches[0]!;
	const path: string[] = [];
	for (let current = shape; ;) {
		check();
		if (
			current.hasAttribute('Master') ||
			current.hasAttribute('MasterShape') ||
			/^(1|true)$/i.test(attribute(current, 'Del') ?? '') ||
			!['Shape', 'Group'].includes(attribute(current, 'Type') ?? '')
		)
			unsupported();
		const parent = current.parentNode?.parentNode as Element | undefined;
		if (parent === contents) break;
		if (!parent || parent.localName !== 'Shape' || attribute(parent, 'Type') !== 'Group')
			unsupported();
		if (changesMasterSize(format)) fail('UNSUPPORTED_MASTER_EDIT', 'Resize the group as a whole.');
		path.push(attribute(current, 'ID') ?? unsupported());
		assertShapeLocks(parent, document, [
			...(format.text !== undefined ? ['LockTextEdit'] : []),
			...(Object.keys(format).some((key) => key !== 'text') ? ['LockFormat'] : []),
		]);
		current = parent;
	}
	path.reverse();
	return {
		shape,
		instance(root: Element): Element | undefined {
			let target = root;
			for (const id of path) {
				check();
				const members = shapesOf(target).filter((node) => attribute(node, 'MasterShape') === id);
				if (members.length > 1) unsupported();
				const member = members[0];
				if (!member || /^(1|true)$/i.test(attribute(member, 'Del') ?? '')) return undefined;
				if (member.hasAttribute('Master')) unsupported();
				target = member;
			}
			return target;
		},
	};
}
