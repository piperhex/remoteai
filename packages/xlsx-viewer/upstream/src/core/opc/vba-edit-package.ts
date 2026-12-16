/**
 * The package-wide steps of a VBA project edit: the main part the product loaded becomes the
 * package's one main part, and every project relationship from any other part is taken out with
 * the project it names, so the edited package can only run what its main part declares.
 */
import { contentTypeForPart } from './content-types';
import { partNameKey } from './part-names';
import { assertExclusiveTargets } from './part-references';
import { signatureRemoval } from './signature/package';
import { RELATIONSHIP_TYPES } from './relationship-types';
import { isRelationshipsItem, relationshipSource } from './relationships';
import {
	VBA_RELATIONSHIP_TYPES,
	isVbaSignatureRelationship,
	officeMainType,
} from './vba-content-types';
import type { PlanBuilder } from './vba-edit-plan';
import { MAIN_PART_RELATIONSHIPS, readPartRelationships } from './vba-part';

const VISIO_DOCUMENT = 'http://schemas.microsoft.com/visio/2010/relationships/document';

/** Apply signature cleanup to the planned metadata, so edits to the same XML compose. */
export async function removeInvalidatedSignatures(plan: PlanBuilder): Promise<void> {
	if (!plan.writes.size && !plan.removes.size) return;
	const names = new Set(plan.reader.names);
	for (const item of plan.removes) names.delete(item);
	for (const item of plan.writes.keys()) names.add(item);
	const edit = await signatureRemoval({
		names: [...names],
		text(name) {
			if (!names.has(name)) return undefined;
			const written = plan.writes.get(name);
			if (written === undefined) return plan.reader.text(name);
			if (typeof written === 'string') return written;
			throw new Error(`Invalid signature metadata in ${name}.`);
		},
	});
	if (!edit) return;
	for (const item of edit.removes) {
		if (plan.writes.has(item)) throw new Error(`Conflicting signature and VBA edits to ${item}.`);
		plan.removes.add(item);
	}
	for (const [item, xml] of edit.writes) plan.writes.set(item, xml);
	plan.notice('package-signatures-removed');
}

/** Refuse a plan in which a VBA part doubles as document content or another VBA part. */
export async function protectDocumentParts(plan: PlanBuilder, main?: string): Promise<void> {
	const targets = new Set<string>();
	for (const name of plan.removes) {
		if (plan.writes.has(name)) throw new Error(`Conflicting VBA edits to ${name}.`);
		if (!isRelationshipsItem(name)) targets.add(partNameKey(name));
	}
	for (const name of plan.writes.keys())
		if (!isRelationshipsItem(name) && partNameKey(name) !== '[content_types].xml')
			targets.add(partNameKey(name));
	if (main && targets.has(partNameKey(main)))
		throw new Error('The document main part is also a VBA target.');
	const roles = new Map<string, string>();
	await assertExclusiveTargets(plan.reader, targets, (type, target) => {
		if (
			type !== VBA_RELATIONSHIP_TYPES.vbaProject &&
			type !== VBA_RELATIONSHIP_TYPES.wordVbaData &&
			!isVbaSignatureRelationship(type)
		)
			return false;
		if (roles.has(target)) return roles.get(target) === type;
		roles.set(target, type);
		return true;
	});
}

/**
 * Points the package's main-part relationship at `loaded`, the part the product read and saves,
 * replacing every other one; another main part it named loses its macro-enabled type.
 */
export async function adoptMainPart(plan: PlanBuilder, loaded: string): Promise<void> {
	const mains = (await readPartRelationships(plan.reader, plan.index, '', true)).filter(
		({ relationship }) => MAIN_PART_RELATIONSHIPS.has(relationship.type),
	);
	const product = officeMainType(contentTypeForPart(plan.types, loaded))?.product;
	const type =
		mains[0]?.relationship.type ??
		(product === 'visio' ? VISIO_DOCUMENT : RELATIONSHIP_TYPES.officeDocument);
	for (const { target } of mains) {
		const other = target ? plan.index.find(target) : undefined;
		if (!other || partNameKey(other) === partNameKey(loaded)) continue;
		const kind = officeMainType(contentTypeForPart(plan.types, other));
		if (kind?.macroEnabled && kind.macroFreeType) plan.setType(other, kind.macroFreeType);
	}
	await plan.relink('', (relationship) => MAIN_PART_RELATIONSHIPS.has(relationship.type), [
		{ type, target: loaded, mode: 'Internal' },
	]);
	plan.notice('main-part-restored');
}

/**
 * Takes every project relationship out of every part but `mainPart` (whose own are the edit's),
 * and removes the projects they name with their data and signature parts, except `keep`.
 */
export async function stripForeignProjects(
	plan: PlanBuilder,
	mainPart: string | undefined,
	keep: string | undefined,
): Promise<void> {
	const mainKey = mainPart === undefined ? undefined : partNameKey(mainPart);
	const keepKey = keep === undefined ? undefined : partNameKey(keep);
	for (const relsItem of plan.reader.names) {
		if (!isRelationshipsItem(relsItem) || plan.removes.has(relsItem)) continue;
		const source = relationshipSource(relsItem);
		if (source === undefined || partNameKey(source) === mainKey) continue;
		let relationships;
		try {
			relationships = await readPartRelationships(plan.reader, plan.index, source, true);
		} catch {
			continue; // Relationships no reader can parse relate nothing.
		}
		const projects = relationships.filter(
			({ relationship }) => relationship.type === VBA_RELATIONSHIP_TYPES.vbaProject,
		);
		if (!projects.length) continue;
		for (const { target } of projects) {
			const item = target ? plan.index.find(target) : undefined;
			if (item && partNameKey(item) !== keepKey && !plan.removes.has(item))
				await removeProject(plan, item);
		}
		await plan.relink(
			source,
			(relationship) => relationship.type === VBA_RELATIONSHIP_TYPES.vbaProject,
		);
		plan.notice('unreferenced-project-removed');
	}
}

async function removeProject(plan: PlanBuilder, item: string): Promise<void> {
	let related: { relationship: { type: string }; target: string }[] = [];
	try {
		related = await readPartRelationships(plan.reader, plan.index, item);
	} catch {
		// Its relationships part goes with it either way.
	}
	for (const { relationship, target } of related) {
		const part = plan.index.find(target);
		if (!part) continue;
		if (isVbaSignatureRelationship(relationship.type)) {
			plan.remove(part);
			plan.notice('signatures-removed');
		} else if (relationship.type === VBA_RELATIONSHIP_TYPES.wordVbaData) plan.remove(part);
	}
	plan.remove(item);
}
