import {
	parseAppProperties,
	parseCoreProperties,
	parseCustomProperties,
} from '../../opc/properties/index';
import { parseReadOnlyXml, relAttr } from '../../xml/index';
import type {
	CustomWorkbookView,
	DefinedName,
	ModernPasswordHash,
	SheetState,
	WorkbookProperties,
} from '../model';
import { readCustomWorkbookViews } from './custom-views';
import { readFormulaText } from './formula-text';
import { readModernHash } from './password-hash';
import { att, xAtt, boolAttr, numAttr, xChildren, xFirst } from './xml-util';

/** Defined name attributes the model keeps without interpreting them. */
export const NAME_EXTRA_ATTRIBUTES = [
	'function',
	'vbProcedure',
	'xlm',
	'customMenu',
	'description',
	'help',
	'statusBar',
	'shortcutKey',
	'functionGroupId',
	'publishToServer',
	'workbookParameter',
] as const;

export interface SheetEntry {
	name: string;
	sheetId: number;
	state: SheetState;
	relId: string;
}

export interface WorkbookPart {
	codeName?: string;
	sheets: SheetEntry[];
	definedNames: DefinedName[];
	date1904: boolean;
	activeTab: number;
	structureLocked: boolean;
	fullCalcOnLoad: boolean;
	/** `workbookProtection workbookPassword` (legacy hash, hex). */
	workbookPasswordHash?: string;
	/** `workbookProtection workbookAlgorithmName` and friends (Excel 2013+ agile hash). */
	workbookModernHash?: ModernPasswordHash;
	/** `oleSize ref`. */
	oleSize?: string;
	/** `customWorkbookViews`, when the part has them. */
	customViews?: CustomWorkbookView[];
	/** `calcPr calcMode`: `manual` (and `autoNoTable`, read as automatic). */
	calcMode?: 'auto' | 'manual';
	refMode?: 'A1' | 'R1C1';
	/** `calcPr iterate` with its count (default 100) and maximum change (default 0.001). */
	iterate?: { count: number; delta: number };
}

export function parseWorkbookPart(xml: string): WorkbookPart {
	const root = parseReadOnlyXml(xml, { label: 'XLSX workbook' }).documentElement;
	const sheets: SheetEntry[] = [];
	xChildren(xFirst(root, 'sheets') ?? root, 'sheet').forEach((node, index) => {
		const state = att(node, 'state');
		sheets.push({
			name: xAtt(node, 'name') ?? `Sheet${index + 1}`,
			sheetId: numAttr(node, 'sheetId') ?? index + 1,
			state: state === 'hidden' || state === 'veryHidden' ? state : 'visible',
			relId: relAttr(node, 'id') ?? '',
		});
	});
	const definedNames: DefinedName[] = [];
	for (const node of xChildren(xFirst(root, 'definedNames') ?? root, 'definedName')) {
		const name: DefinedName = {
			name: att(node, 'name') ?? '',
			formula: readFormulaText(node.textContent ?? ''),
		};
		const local = numAttr(node, 'localSheetId');
		if (local !== undefined) name.localSheet = local;
		if (boolAttr(node, 'hidden')) name.hidden = true;
		const comment = xAtt(node, 'comment');
		if (comment) name.comment = comment;
		const extra: Record<string, string> = {};
		for (const key of NAME_EXTRA_ATTRIBUTES) {
			const value = att(node, key);
			if (value !== undefined) extra[key] = value;
		}
		if (Object.keys(extra).length) name.extra = extra;
		if (name.name) definedNames.push(name);
	}
	const view = xFirst(xFirst(root, 'bookViews'), 'workbookView');
	const protection = xFirst(root, 'workbookProtection');
	const password = att(protection, 'workbookPassword');
	const modernHash = readModernHash(protection, 'workbook');
	const calcPr = xFirst(root, 'calcPr');
	const calcMode = att(calcPr, 'calcMode');
	const refMode = att(calcPr, 'refMode');
	const iterate = boolAttr(calcPr, 'iterate', false)
		? {
				count: numAttr(calcPr, 'iterateCount') ?? 100,
				delta: numAttr(calcPr, 'iterateDelta') ?? 0.001,
			}
		: undefined;
	const oleSize = att(xFirst(root, 'oleSize'), 'ref');
	const customViews = xFirst(root, 'customWorkbookViews');
	const codeName = att(xFirst(root, 'workbookPr'), 'codeName');
	return {
		...(codeName ? { codeName } : {}),
		...(customViews ? { customViews: readCustomWorkbookViews(customViews) } : {}),
		...(oleSize ? { oleSize } : {}),
		...(iterate ? { iterate } : {}),
		...(password ? { workbookPasswordHash: password } : {}),
		...(modernHash ? { workbookModernHash: modernHash } : {}),
		...(calcMode === 'manual' ? { calcMode: 'manual' as const } : {}),
		...(refMode === 'A1' || refMode === 'R1C1' ? { refMode } : {}),
		sheets,
		definedNames,
		date1904: boolAttr(xFirst(root, 'workbookPr'), 'date1904', false),
		activeTab: numAttr(view, 'activeTab') ?? 0,
		structureLocked: boolAttr(protection, 'lockStructure', false),
		fullCalcOnLoad: boolAttr(xFirst(root, 'calcPr'), 'fullCalcOnLoad', false),
	};
}

/**
 * Reads `docProps/core.xml`, `docProps/app.xml` and `docProps/custom.xml` through the shared
 * OPC property model. `custom` is set only when the package has a custom properties part.
 */
export function parseDocProps(
	core: string | undefined,
	app: string | undefined,
	custom?: string,
): WorkbookProperties {
	return {
		...parseCoreProperties(core),
		...parseAppProperties(app),
		...(custom !== undefined ? { custom: parseCustomProperties(custom) } : {}),
	};
}
