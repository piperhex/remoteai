import { readBasicPart } from '../../vba/basic-source';
import type { XlsxLoadLimits } from '../read/limits';
import { openOdsPackage } from './read';

/** Read one explicitly named plain Basic module as untrusted text. This does
 * not enable macros, import a library or follow any document event binding. */
export async function readOdsBasicModule(
	input: Uint8Array | ArrayBuffer,
	name: string,
	library = 'Standard',
	limits: XlsxLoadLimits = {},
): Promise<string> {
	const { zip, resolved } = await openOdsPackage(input, limits);
	return readBasicPart(zip, name, library, resolved.maxXmlElements);
}
