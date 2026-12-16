import { replaceLegacyProject } from '../../vba/legacy-copy';
import { canReplaceLegacyExcelProject } from '../../vba/legacy-preservation';
import type { VbaProjectModel } from '../../vba/project';
import type { Workbook } from '../model';

/** The base is freshly decoded from the retained original. The scalar-copy
 * writer has already required every non-workbook stream to survive unchanged. */
export function writeLegacyProject(copy: Uint8Array, base: Workbook, project: VbaProjectModel) {
	const part = base.vba?.partName;
	const original = part && base.source?.parts.get(part);
	if (
		!base.legacyVbaCopy ||
		!original ||
		!base.vba?.trusted ||
		base.vba.suspicious ||
		base.vba.signed ||
		!canReplaceLegacyExcelProject(copy)
	)
		throw new Error('This project cannot be written to the original Excel 97-2003 storage.');
	return replaceLegacyProject(copy, original, project, 'excel');
}
