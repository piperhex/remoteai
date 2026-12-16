// What a save to .ods cannot hold, as plain-language messages for the `onLoss` callback.
import type { Workbook } from '../model';

/** Adds one message to `loss` for each kind of feature `workbook` uses that .ods does not keep. */
export function reportLosses(workbook: Workbook, loss: Set<string>, selectedBasic = false): void {
	const sheets = workbook.sheets;
	if (workbook.hasCustomRibbon) loss.add('Excel ribbon customizations are not saved in .ods.');
	if (sheets.some((sheet) => sheet.namedSheetViews?.length))
		loss.add('Only the Default sheet view is saved in .ods.');
	if (workbook.structureLocked && (workbook.workbookPasswordHash || workbook.workbookModernHash))
		loss.add('The workbook structure password is not saved in .ods.');
	if (sheets.some((sheet) => sheet.state === 'veryHidden'))
		loss.add('Very hidden sheets are saved as hidden in .ods.');
	if (workbook.format === 'xlam' || (workbook.format === 'xls' && workbook.legacyAddin))
		loss.add('Excel add-in functionality is not saved in .ods.');
	if (
		workbook.vba?.hasProject ||
		workbook.vba?.macroSheets ||
		workbook.vba?.suspicious ||
		(workbook.format !== 'ods' && workbook.requiresMacroCopy)
	)
		loss.add('VBA projects and macro sheets are not preserved in .ods.');
	if (selectedBasic)
		loss.add(
			'Only the selected Basic modules are copied to .ods. Other scripts, event bindings and dialogs are omitted.',
		);
	else if (workbook.format === 'ods' && workbook.requiresMacroCopy)
		loss.add('Basic modules, other scripts, event bindings and dialogs are omitted from .ods.');
	if (sheets.some((s) => s.drawings.some((d) => d.kind !== 'image' && d.kind !== 'chart')))
		loss.add('Shapes and unsupported drawing objects are not saved in .ods.');
	if (sheets.some((s) => s.tables.length))
		loss.add(
			'Excel tables use named database ranges in .ods. Table styles and automatic totals are not retained.',
		);
	if (sheets.some((s) => s.preserved.has('source:unsupportedPivotNames') && !s.odsReports?.length))
		loss.add('Unsupported Excel PivotTables are saved as cells in .ods.');
	if (
		sheets.some(
			(s) => s.protection?.passwordHash || s.protection?.modernHash || s.protection?.allow?.length,
		)
	)
		loss.add('Sheet passwords and custom protection permissions are not saved in .ods.');
	if (sheets.some((s) => s.headerFooterImages))
		loss.add('Header and footer pictures are not saved in .ods.');
}
