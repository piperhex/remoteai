/**
 * The VBA project of a Visio package, read through the shared `opc/vba` inspection with the
 * package's own limits. The project is described and kept, never parsed or run; the inspection is
 * loaded only for a package that shows a sign of macros.
 */
import { hasUntrustedVbaProject, readShownVba } from '../opc/vba-sign';
import type { VbaLoad } from '../opc/vba-product';
import { VisioPackage, type VisioPackageLimits } from './package';
import { fail } from './package-common';
import { related } from './parts';
import { elements, type XmlElement } from '../xml/index';

/** The macros of a package whose main part has `mainType`, and the warning a load shows. */
export async function readVisioVba(
	pkg: VisioPackage,
	mainType: string | undefined,
	documentPart: string,
	types?: XmlElement,
): Promise<VbaLoad> {
	const rels = (await pkg.relationships(documentPart)).values();
	return readShownVba(
		{
			mainPart: documentPart,
			mainType,
			...(types
				? { declaredTypes: elements(types).map((node) => node.getAttribute('ContentType') ?? '') }
				: {}),
			relationships: rels,
			root: (await pkg.relationships('')).values(),
			names: pkg.paths(),
		},
		(vba) => vba.bytesPackageReader(pkg),
		'drawing',
	);
}

/**
 * Refuses to edit or convert a drawing whose VBA project it does not trust (see
 * `hasUntrustedVbaProject`): such a project is never carried into a saved package. The caller
 * removes it first with `vbaProject: null`.
 */
export async function refuseUntrustedVisioVba(
	pkg: VisioPackage,
	mainType: string,
	documentPart: string,
	types?: XmlElement,
): Promise<void> {
	if (hasUntrustedVbaProject((await readVisioVba(pkg, mainType, documentPart, types)).vba))
		fail(
			'UNSUPPORTED_EDIT_PACKAGE',
			'The package has a VBA project it does not trust; remove it (vbaProject: null) first.',
		);
}

/** The bytes of a drawing's VBA project, if it has one, read under the package limits. */
export async function readVisioVbaProject(
	input: Uint8Array | ArrayBuffer,
	limits: Partial<VisioPackageLimits> = {},
): Promise<Uint8Array | undefined> {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	const pkg = await VisioPackage.open(bytes, limits, 1);
	const vba = await import('../opc/vba');
	const name = await vba.vbaProjectPart(vba.bytesPackageReader(pkg));
	return name ? new Uint8Array(await pkg.readBytes(name)) : undefined;
}

/**
 * The document part an edit of `input` reads (the target of its one Visio document relationship),
 * so a project change makes it the package's main part; undefined when the package has none.
 */
export async function visioDocumentPart(
	input: Uint8Array | ArrayBuffer,
	limits: Partial<VisioPackageLimits> = {},
): Promise<string | undefined> {
	const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
	try {
		return await related(await VisioPackage.open(bytes, limits, 1), '', 'document');
	} catch {
		return undefined;
	}
}
