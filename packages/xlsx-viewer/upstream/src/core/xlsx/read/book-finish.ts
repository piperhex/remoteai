// Workbook-level steps shared by the package readers (.xlsx and .xlsb): print areas moved from
// their defined names onto the sheets' page setup, and the document property parts.
import { parseRange } from '../address';
import type { Workbook, WorkbookProperties } from '../model';
import { parseDocProps } from './workbook-part';

const PRINT_AREA = '_xlnm.Print_Area';

/** Moves single-range `_xlnm.Print_Area` names onto their sheet's page setup. */
export function liftPrintAreas(workbook: Workbook): void {
	workbook.definedNames = workbook.definedNames.filter((name) => {
		if (name.name !== PRINT_AREA || name.localSheet === undefined) return true;
		const sheet = workbook.sheets[name.localSheet];
		const match = /^(?:'(?:[^']|'')+'|[^!,]+)!([$A-Z0-9:]+)$/i.exec(name.formula.trim());
		const range = match ? parseRange(match[1] ?? '') : undefined;
		if (!sheet || !range) return true;
		sheet.pageSetup = { ...sheet.pageSetup, printArea: range };
		return false;
	});
}

/** Document properties; a malformed property part is reported and read as empty. */
export function readProperties(
	core: string | undefined,
	app: string | undefined,
	custom: string | undefined,
	warn: (message: string) => void,
): WorkbookProperties {
	const attempt = <T>(read: () => T, fallback: T, what: string): T => {
		try {
			return read();
		} catch {
			warn(`The ${what} part could not be read; its properties are not shown.`);
			return fallback;
		}
	};
	return {
		...attempt(() => parseDocProps(core, undefined), {}, 'core document properties'),
		...attempt(() => parseDocProps(undefined, app), {}, 'extended document properties'),
		...(custom === undefined
			? {}
			: attempt(() => parseDocProps(undefined, undefined, custom), {}, 'custom properties')),
	};
}
