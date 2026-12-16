// Excel 97-2003 (.xls and .xla, BIFF8) import through the shared ole2 reader.
import {
	readXlsWorkbook,
	XlsReadError,
	type XlsWorkbook,
} from '@christophervr/ole2/legacy-excel-workbook';
import { readLegacyOfficeMetadata } from '@christophervr/ole2/legacy-office-metadata';
import { sharedWeakMap } from '../../opc/shared-state';
import { defaultViewWorkbook } from '../named-views';
import type { VbaProjectModel } from '../../vba/project';
import type { DefinedName, Workbook, WorkbookProperties } from '../model';
import { internStyle } from '../styles';
import { createWorkbook, createWorksheet } from '../workbook';
import { mapSheet } from './legacy-xls-sheet';
import { defaultXfIndex, xfToCellStyle } from './legacy-xls-styles';

export type LegacyXlsErrorCode = 'encrypted' | 'unsupported-version' | 'corrupt';

/** The .xls file cannot be opened: encrypted, older than Excel 97 (BIFF5 and before) or corrupt. */
export class LegacyXlsError extends Error {
	readonly code: LegacyXlsErrorCode;
	constructor(message: string, code: LegacyXlsErrorCode = 'corrupt') {
		super(message);
		this.name = 'LegacyXlsError';
		this.code = code;
	}
}

const MESSAGES: Readonly<Record<LegacyXlsErrorCode, string>> = {
	encrypted:
		'This .xls workbook is password protected. Remove the password in Excel and open it again.',
	'unsupported-version':
		'This workbook uses an Excel format older than Excel 97 (BIFF5 or earlier), which is not supported.',
	corrupt: 'This file is not a readable Excel 97-2003 (.xls) workbook.',
};

const toBytes = (input: Uint8Array | ArrayBuffer): Uint8Array =>
	input instanceof Uint8Array ? input : new Uint8Array(input);

function readSource(bytes: Uint8Array): XlsWorkbook {
	try {
		return readXlsWorkbook(bytes);
	} catch (error) {
		if (error instanceof XlsReadError) {
			const wrapped = new LegacyXlsError(MESSAGES[error.code], error.code);
			wrapped.cause = error;
			throw wrapped;
		}
		const wrapped = new LegacyXlsError(MESSAGES.corrupt);
		wrapped.cause = error;
		throw wrapped;
	}
}

function properties(bytes: Uint8Array): WorkbookProperties {
	let summary: ReturnType<typeof readLegacyOfficeMetadata>;
	try {
		summary = readLegacyOfficeMetadata(bytes);
	} catch {
		return {};
	}
	const out: WorkbookProperties = {};
	if (summary?.title) out.title = summary.title;
	if (summary?.subject) out.subject = summary.subject;
	if (summary?.author) out.creator = summary.author;
	if (summary?.keywords) out.keywords = summary.keywords;
	if (summary?.comments) out.description = summary.comments;
	if (summary?.lastAuthor) out.lastModifiedBy = summary.lastAuthor;
	if (summary?.application) out.application = summary.application;
	return out;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

// Keep the BIFF source off the editable and collaborative model. A converted sheet
// index differs from a binary tab index when the file contains chart or macro tabs.
const originals = sharedWeakMap<Workbook, { bytes: Uint8Array; tabs: number[]; xf: number }>(
	'xlsx.biffSource.v2',
);

export async function saveLegacyXls(
	workbook: Workbook,
	project?: VbaProjectModel,
): Promise<Uint8Array> {
	const original = originals.get(workbook);
	if (!original || workbook.format !== 'xls')
		throw new Error('A binary copy requires the original .xls workbook.');
	const { writeLegacyCopy } = await import('./legacy-xls-save');
	const base = await readLegacyWorkbook(original.bytes, false);
	const copy = writeLegacyCopy(
		original.bytes,
		original.tabs,
		base,
		defaultViewWorkbook(workbook),
		original.xf,
	);
	if (!project) return copy;
	const { writeLegacyProject } = await import('./legacy-xls-project');
	return writeLegacyProject(copy, base, project);
}

/** Loads an Excel 97-2003 workbook into the model (`workbook.format` is `'xls'`). */
export async function loadLegacyXls(input: Uint8Array | ArrayBuffer): Promise<Workbook> {
	return readLegacyWorkbook(Uint8Array.from(toBytes(input)), true);
}

async function readLegacyWorkbook(bytes: Uint8Array, keepSource: boolean): Promise<Workbook> {
	const xls = readSource(bytes);
	const workbook = createWorkbook();
	workbook.format = 'xls';
	workbook.date1904 = xls.date1904;
	workbook.properties = properties(bytes);
	if (xls.structureLocked) workbook.structureLocked = true;
	const warnings = workbook.warnings;
	warnings.push(
		'Opened an Excel 97-2003 (.xls) workbook. Save converts it to .xlsx. Save As can keep the original format for supported cell value changes. Rich text runs, named cell styles, print settings and the workbook theme are not imported.',
	);

	const defaultXf = defaultXfIndex(xls);
	const defaultSource = xls.xfs[defaultXf];
	if (defaultSource) {
		const style = xfToCellStyle(xls, defaultSource);
		workbook.styles = [style];
		workbook.namedStyles = [{ name: 'Normal', style, builtinId: 0 }];
	}
	const styleIds = new Map<number, number>();
	const resolve = (xf: number): number => {
		const known = styleIds.get(xf);
		if (known !== undefined) return known;
		const source = xls.xfs[xf];
		const id = xf === defaultXf || !source ? 0 : internStyle(workbook, xfToCellStyle(xls, source));
		styleIds.set(xf, id);
		return id;
	};

	const sheetIndex = new Map<number, number>();
	workbook.sheets = [];
	let undecoded = 0;
	let external = false;
	xls.sheets.forEach((source, index) => {
		if (source.kind !== 'worksheet') {
			const kind = source.kind === 'chart' ? 'chart sheet' : `${source.kind} sheet`;
			warnings.push(
				`Skipped the ${kind} "${source.name}": only worksheets are imported from .xls.`,
			);
			return;
		}
		const mapped = mapSheet(source, workbook.sheets.length + 1, resolve);
		sheetIndex.set(index, workbook.sheets.length);
		workbook.sheets.push(mapped.sheet);
		undecoded += mapped.undecodedFormulas;
		external ||= mapped.externalReferences;
		if (source.unsupported.length)
			warnings.push(
				`Sheet "${source.name}" has ${source.unsupported.join(', ')} that the .xls import does not display or include in a converted copy.`,
			);
	});
	if (workbook.sheets.length === 0) {
		workbook.sheets.push(createWorksheet('Sheet1', 1));
		warnings.push('The .xls file has no worksheets; an empty sheet was added.');
	}
	workbook.activeSheet = sheetIndex.get(xls.activeSheet) ?? 0;

	workbook.definedNames = [];
	let skippedNames = 0;
	for (const name of xls.names) {
		if (name.isFunction && name.name.startsWith('_xlfn.')) continue;
		const local = name.localSheet === undefined ? undefined : sheetIndex.get(name.localSheet);
		if (name.formula === undefined || (name.localSheet !== undefined && local === undefined)) {
			skippedNames++;
			continue;
		}
		const defined: DefinedName = {
			name: name.builtin ? `_xlnm.${name.name}` : name.name,
			formula: name.formula,
		};
		if (local !== undefined) defined.localSheet = local;
		if (name.hidden) defined.hidden = true;
		workbook.definedNames.push(defined);
	}

	if (undecoded)
		warnings.push(
			`${plural(undecoded, 'formula')} could not be decoded from the .xls file and ${undecoded === 1 ? 'is' : 'are'} kept as cached values.`,
		);
	if (skippedNames)
		warnings.push(
			`${plural(skippedNames, 'defined name')} could not be decoded and ${skippedNames === 1 ? 'was' : 'were'} skipped.`,
		);
	if (external)
		warnings.push(
			'Formulas that reference other workbooks keep their cached values; external links are not imported.',
		);
	const macros = xls.unsupported.includes('VBA macros');
	if (macros || xls.sheets.some((sheet) => sheet.kind === 'macro' || sheet.kind === 'vba'))
		workbook.requiresMacroCopy = true;
	const { importLegacyWorkbookIdentity } = await import('./legacy-xls-vba');
	const retained = await importLegacyWorkbookIdentity(
		workbook,
		bytes,
		macros && xls.sheets.length === workbook.sheets.length,
	);
	if (workbook.legacyAddin)
		warnings[0] =
			'Opened an Excel 97-2003 add-in. Keep the original .xla file. Save As can keep the original format for supported cell value changes. Legacy signatures, rich text runs, named cell styles, print settings and the workbook theme are not converted.';
	if (macros) {
		if (retained && workbook.legacyAddin) {
			warnings.push('The .xlam copy includes the add-in’s VBA project.');
		} else if (retained) {
			warnings[0] =
				'Opened an Excel 97-2003 workbook with its VBA project. Save an .xlsm copy and keep the original. Legacy signatures, rich text runs, named cell styles, print settings and the workbook theme are not converted.';
		} else if (workbook.legacyAddin) {
			warnings.push(
				'The add-in’s VBA project or its worksheet bindings could not be converted safely. A converted copy will omit the project.',
			);
		} else {
			warnings.push(
				'The legacy VBA project or its worksheet bindings could not be converted safely. The .xlsx copy excludes macros. Keep the original .xls file.',
			);
		}
	}
	for (const item of xls.unsupported) {
		if (item === 'VBA macros') continue;
		warnings.push(
			`The .xls file contains ${item}, which ${item.endsWith('s') ? 'are' : 'is'} omitted from the converted copy.`,
		);
	}
	if (keepSource) originals.set(workbook, { bytes, tabs: [...sheetIndex.keys()], xf: defaultXf });
	return workbook;
}
