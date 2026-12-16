import { NS, elements, parseXml, type XmlElement } from '../../xml/index';
import { columnLabel, quoteSheetName } from '../address';
import { WORKBOOK_TAIL as KEPT_TAIL } from '../workbook-order';
import { isCellError, type DefinedName, type Workbook } from '../model';
import { writeFormulaText } from '../read/formula-text';
import { selfContainedXml } from '../read/xml-util';
import { modernHashValues } from './password-hash';
import { customWorkbookViewsXml } from './custom-views';
import { XML_HEADER, attrs, escapeAttr, escapeText, inlineFragment, xstring } from './xml-out';

/** CT_Workbook children kept verbatim from the source, by position in the schema sequence. */
const KEPT_BEFORE_SHEETS = ['fileVersion', 'fileSharing'];

export interface SheetRef {
	name: string;
	sheetId: number;
	state: string;
	relId: string;
}

const copyAttrs = (node: XmlElement | undefined, skip: readonly string[]) =>
	node
		? Array.from(node.attributes)
				.filter((a) => !skip.includes(a.name) && a.name !== 'xmlns')
				.map((a) => ` ${a.name}="${escapeAttr(a.value)}"`)
				.join('')
		: '';

/** Window positions are sheet indexes. Keep each window on the same tab across reorders
 * and keep the whole view element, including visibility, extension lists and window IDs. */
function workbookViews(
	kept: ReadonlyMap<string, XmlElement>,
	sheets: readonly SheetRef[],
	activeTab: number,
	showWindow: boolean,
	hideWindow: boolean,
): string {
	const views = kept.get('bookViews');
	const windows = views && elements(views).filter((node) => node.localName === 'workbookView');
	if (!views || !windows?.length) {
		const hidden = hideWindow ? ' visibility="hidden"' : '';
		return `<bookViews><workbookView${hidden}${activeTab ? ` activeTab="${activeTab}"` : ''}/></bookViews>`;
	}
	if (hideWindow)
		for (const view of windows)
			if (view.getAttribute('visibility') !== 'veryHidden')
				view.setAttribute('visibility', 'hidden');
	if (
		showWindow &&
		windows.every((view) =>
			['hidden', 'veryHidden'].includes(view.getAttribute('visibility') ?? ''),
		)
	)
		windows[0]!.removeAttribute('visibility');
	const original = kept.get('sheets');
	const previous = original ? elements(original).filter((node) => node.localName === 'sheet') : [];
	const byId = new Map(sheets.map((sheet, index) => [sheet.sheetId, index]));
	const remap = (view: XmlElement, name: string, fallback: number) => {
		const index = Number(view.getAttribute(name) ?? '0');
		const id = previous[index]?.getAttribute('sheetId');
		const current = id ? byId.get(Number(id)) : undefined;
		return current !== undefined && sheets[current]?.state === 'visible' ? current : fallback;
	};
	for (const [index, view] of windows.entries()) {
		const active = index === 0 ? activeTab : remap(view, 'activeTab', activeTab);
		if (active || view.hasAttribute('activeTab')) view.setAttribute('activeTab', String(active));
		if (view.hasAttribute('firstSheet'))
			view.setAttribute('firstSheet', String(remap(view, 'firstSheet', 0)));
	}
	return inlineFragment(selfContainedXml(views));
}

function absoluteRange(
	range: NonNullable<NonNullable<Workbook['sheets'][number]['pageSetup']>['printArea']>,
): string {
	const cell = (row: number, col: number) => `$${columnLabel(col)}$${row + 1}`;
	return `${cell(range.start.row, range.start.col)}:${cell(range.end.row, range.end.col)}`;
}

/** Whether a cached result is missing or will be omitted because calculation is still busy. */
function hasUncachedResult(workbook: Workbook): boolean {
	return workbook.sheets.some((sheet) => {
		for (const row of sheet.rows.values())
			for (const { formula, value } of row.values())
				if (
					(formula !== undefined && (value === null || value === undefined)) ||
					(isCellError(value) && value.error === '#BUSY!')
				)
					return true;
		return false;
	});
}

/** Defined names plus print areas lifted onto page setup at load time. */
export function definedNamesOf(workbook: Workbook): DefinedName[] {
	const names = workbook.definedNames.filter(
		(name) =>
			name.name &&
			(name.localSheet === undefined ||
				(name.localSheet >= 0 && name.localSheet < workbook.sheets.length)),
	);
	workbook.sheets.forEach((sheet, index) => {
		const area = sheet.pageSetup?.printArea;
		if (!area || names.some((n) => n.name === '_xlnm.Print_Area' && n.localSheet === index)) return;
		names.push({
			name: '_xlnm.Print_Area',
			formula: `${quoteSheetName(sheet.name)}!${absoluteRange(area)}`,
			localSheet: index,
		});
	});
	return names;
}

/** The `externalReferences` element without the references of removed links. */
function externalReferencesXml(
	node: XmlElement | undefined,
	drop: ReadonlySet<string> | undefined,
): string {
	if (!node) return '';
	if (!drop?.size) return inlineFragment(selfContainedXml(node));
	const keep = elements(node).filter((item) => !drop.has(item.getAttributeNS(NS.r, 'id') ?? ''));
	return keep.length
		? `<externalReferences>${keep.map((item) => inlineFragment(selfContainedXml(item))).join('')}</externalReferences>`
		: '';
}

/** Builds `workbook.xml`, carrying unmodelled elements of the source part. */
export function workbookXml(
	workbook: Workbook,
	sheets: readonly SheetRef[],
	activeTab: number,
	sourceXml: string | undefined,
	pivotCachesXml: string | undefined,
	strict: boolean,
	links: {
		/** Make the converted workbook accessible when all of the add-in's windows were hidden. */
		showWindow?: boolean;
		/** A newly converted add-in opens without exposing the workbook grid. */
		hideWindow?: boolean;
		/** Relationship ids of removed links: their `externalReference` is left out. */
		dropRelIds?: ReadonlySet<string>;
		/** The startup prompt set in this session (`workbookPr updateLinks`). */
		updateLinks?: string | undefined;
	} = {},
): string {
	const kept = new Map<string, XmlElement>();
	let root: XmlElement | undefined;
	if (sourceXml) {
		try {
			root = parseXml(sourceXml, { label: 'XLSX workbook' }).documentElement;
			for (const node of elements(root))
				if (node.localName && !kept.has(node.localName)) kept.set(node.localName, node);
		} catch {
			// An unreadable source workbook part contributes nothing.
		}
	}
	const raw = (names: readonly string[]) =>
		names
			.map((name) =>
				kept.has(name) ? inlineFragment(selfContainedXml(kept.get(name) as XmlElement)) : '',
			)
			.join('');
	const conformance = strict ? ' conformance="strict"' : '';
	const preserved = copyAttrs(root, ['xmlns:r', 'conformance']);
	let out = `${XML_HEADER}<workbook xmlns="${NS.x}" xmlns:r="${NS.r}"${conformance}${preserved}>`;
	out +=
		raw(KEPT_BEFORE_SHEETS) ||
		'<fileVersion appName="xl" lastEdited="7" lowestEdited="7" rupBuild="27328"/>';
	const prOwned = links.updateLinks === undefined ? ['date1904'] : ['date1904', 'updateLinks'];
	const codeName = workbook.codeName ? ` codeName="${escapeAttr(workbook.codeName)}"` : '';
	if (codeName) prOwned.push('codeName');
	const updateLinks =
		links.updateLinks === undefined || links.updateLinks === 'userSet'
			? ''
			: ` updateLinks="${escapeAttr(links.updateLinks)}"`;
	out += `<workbookPr${copyAttrs(kept.get('workbookPr'), prOwned)}${codeName}${updateLinks}${workbook.date1904 ? ' date1904="1"' : ''}/>`;
	const protection = kept.get('workbookProtection');
	if (workbook.structureLocked || protection) {
		// The hashes come from the model only: a removed or changed password must not keep the
		// source's hash attributes.
		const skip = [
			'lockStructure',
			'workbookPassword',
			'workbookAlgorithmName',
			'workbookHashValue',
			'workbookSaltValue',
			'workbookSpinCount',
		];
		const modern = Object.entries(modernHashValues(workbook.workbookModernHash, 'workbook'))
			.filter((entry): entry is [string, string] => entry[1] !== undefined)
			.map(([name, value]) => ` ${name}="${escapeAttr(value)}"`)
			.join('');
		const password = workbook.workbookPasswordHash
			? ` workbookPassword="${escapeAttr(workbook.workbookPasswordHash)}"`
			: '';
		const lock = workbook.structureLocked ? ' lockStructure="1"' : '';
		const remaining = copyAttrs(protection, skip);
		if (lock || remaining || modern || password)
			out += `<workbookProtection${remaining}${modern}${password}${lock}/>`;
	}
	out += workbookViews(
		kept,
		sheets,
		activeTab,
		links.showWindow === true,
		links.hideWindow === true,
	);
	out += `<sheets>${sheets
		.map(
			(sheet) =>
				`<sheet${attrs({ name: xstring(sheet.name), sheetId: sheet.sheetId, state: sheet.state === 'visible' ? undefined : sheet.state })} r:id="${sheet.relId}"/>`,
		)
		.join('')}</sheets>`;
	out +=
		raw(['functionGroups']) +
		externalReferencesXml(kept.get('externalReferences'), links.dropRelIds);
	const names = definedNamesOf(workbook);
	if (names.length)
		out += `<definedNames>${names
			.map(
				(name) =>
					`<definedName${attrs({ name: name.name, comment: xstring(name.comment), localSheetId: name.localSheet, hidden: name.hidden || undefined, ...name.extra })}>${escapeText(writeFormulaText(name.formula))}</definedName>`,
			)
			.join('')}</definedNames>`;
	const calc = kept.get('calcPr');
	const mode =
		workbook.calcMode === 'manual'
			? ' calcMode="manual"'
			: workbook.calcMode === undefined && calc?.getAttribute('calcMode') === 'autoNoTable'
				? ' calcMode="autoNoTable"'
				: '';
	const refMode = workbook.refMode ? ` refMode="${escapeAttr(workbook.refMode)}"` : '';
	const iterate = workbook.iterate
		? ` iterate="1" iterateCount="${workbook.iterate.count}" iterateDelta="${workbook.iterate.delta}"`
		: '';
	// The source's calcPr attributes survive (calcId included, 191029 only when the source has
	// none). fullCalcOnLoad is written only when a cached result may be stale, so Excel does not
	// recalculate and ask to save an untouched workbook.
	const owned = [
		'fullCalcOnLoad',
		'calcId',
		'calcMode',
		'refMode',
		'iterate',
		'iterateCount',
		'iterateDelta',
	];
	const sourceAttr = (name: string): string | undefined =>
		calc ? Array.from(calc.attributes).find((a) => a.name === name)?.value : undefined;
	const calcId = sourceAttr('calcId') ?? '191029';
	const recalculate =
		workbook.fullCalcOnLoad || workbook.valuesStale || hasUncachedResult(workbook);
	const sourceFull = sourceAttr('fullCalcOnLoad');
	const fullCalc = recalculate
		? ' fullCalcOnLoad="1"'
		: sourceFull !== undefined
			? ` fullCalcOnLoad="${escapeAttr(sourceFull)}"`
			: '';
	out += `<calcPr${copyAttrs(calc, owned)} calcId="${escapeAttr(calcId)}"${mode}${refMode}${iterate}${fullCalc}/>`;
	// The model owns oleSize; a source's own element is kept only when the model sets none.
	const tailOf = (names: readonly string[]) =>
		names
			.map((name) =>
				name === 'oleSize' && workbook.oleSize
					? `<oleSize ref="${escapeAttr(workbook.oleSize)}"/>`
					: name === 'customWorkbookViews' && workbook.customViews
						? customWorkbookViewsXml(workbook.customViews)
						: raw([name]),
			)
			.join('');
	out +=
		pivotCachesXml === undefined
			? tailOf(KEPT_TAIL)
			: tailOf(KEPT_TAIL.slice(0, 2)) + pivotCachesXml + tailOf(KEPT_TAIL.slice(3));
	return `${out}</workbook>`;
}

export { appXml, coreXml } from './doc-props';
