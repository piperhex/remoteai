import { partNameKey } from '../opc/part-names';
import { assertExclusiveTargets } from '../opc/part-references';
import { RELATIONSHIP_TYPES } from '../opc/relationship-types';
import { mapPackageReader } from '../opc/vba-reader';
import type { VisioPackage } from './package';
import { fail } from './package-common';

/** A page can share an image with a chart, and several charts can share a workbook.
 * Fork the preview when necessary. A shared workbook needs an explicit copy first. */
export async function chartObjectTarget(
	pkg: VisioPackage,
	parts: ReadonlyMap<string, Uint8Array>,
	page: string,
	workbook: string,
): Promise<{ previewPart?: string; replaceId?: string }> {
	const images = [...(await pkg.relationships(workbook)).entries()].filter(
		([, rel]) => rel.type === RELATIONSHIP_TYPES.image && rel.mode === 'Internal',
	);
	if (images.length > 1) fail('INVALID_EDIT', 'The chart has more than one preview.');
	const image = images[0];
	const key = partNameKey(workbook);
	const targets = new Set([key]);
	if (image) targets.add(partNameKey(image[1].target));
	let workbooks = 0;
	let previews = 0;
	await assertExclusiveTargets(mapPackageReader(parts), targets, (type, target, source) => {
		if (target === key) {
			workbooks++;
			return type === RELATIONSHIP_TYPES.package && source === partNameKey(page);
		}
		previews++;
		return true;
	});
	if (workbooks !== 1) fail('INVALID_EDIT', 'The chart workbook does not have a unique owner.');
	if (!image) return {};
	const [id, { target }] = image;
	if (previews === 1 && parts.has(target) && /^visio\/media\/[^/]+\.emf$/iu.test(target))
		return { previewPart: target };
	return { replaceId: id };
}
