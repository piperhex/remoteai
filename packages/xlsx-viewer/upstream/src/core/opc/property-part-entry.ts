import type JSZip from 'jszip';
import { isOversizedPropertyPart } from './properties/limits';
import { PROPERTY_PART_NAMES } from './properties/types';
import { declaredEntrySize } from './zip-limits';

/**
 * Whether a package's `docProps/app.xml` is over the shared property-part bound
 * (`MAX_PROPERTY_PART_BYTES`), judged from its declared size so the part is never inflated.
 * Loaders then leave it unread and saves keep it byte for byte.
 */
export function oversizedAppPropertiesEntry(zip: JSZip): boolean {
	const file = zip.file(PROPERTY_PART_NAMES.app);
	return !!file && isOversizedPropertyPart(declaredEntrySize(file));
}
