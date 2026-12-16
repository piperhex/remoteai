import { buildContentTypesXml } from '../../opc/content-types';
import { NS, buildXml, first, parseXml } from '../../xml/index';
import type { Workbook } from '../model';
import { CONTENT_TYPES, SourceIndex } from '../read/package';
import { xstring } from '../write/xml-out';
import type { XlsbBook } from './workbook';

/** The source index is also the baseline for renaming sheets in carried
 * charts. Use converted sheet ids and translate the original tab positions
 * once, before the ordinary writer follows later tab moves by stable id. */
export function attachWorkbookWindows(
	workbook: Workbook,
	book: XlsbBook,
	positions: ReadonlyMap<number, number>,
): void {
	const parts = (workbook.source ??= { parts: new Map() }).parts;
	const source = new SourceIndex(parts);
	const path = 'xl/workbook.xml';
	const doc = parseXml(source.text(path) ?? `<workbook xmlns="${NS.x}"/>`);
	const root = doc.documentElement;
	const links = first(root, 'externalReferences', NS.x);
	if (book.windows?.length) {
		const views = doc.createElementNS(NS.x, 'bookViews');
		for (const window of book.windows) {
			const view = doc.createElementNS(NS.x, 'workbookView');
			const attributes = {
				...window,
				firstSheet: positions.get(window.firstSheet) ?? 0,
				activeTab: positions.get(window.activeTab) ?? workbook.activeSheet,
			};
			for (const [key, value] of Object.entries(attributes))
				view.setAttribute(key, String(typeof value === 'boolean' ? Number(value) : value));
			views.appendChild(view);
		}
		root.insertBefore(views, links ?? null);
	}
	const sheets = doc.createElementNS(NS.x, 'sheets');
	for (const sheet of workbook.sheets) {
		const entry = doc.createElementNS(NS.x, 'sheet');
		entry.setAttribute('name', xstring(sheet.name));
		entry.setAttribute('sheetId', String(sheet.sheetId));
		entry.setAttribute('state', sheet.state);
		sheets.appendChild(entry);
	}
	root.insertBefore(sheets, links ?? null);
	const encoder = new TextEncoder();
	parts.set(path, encoder.encode(buildXml(doc)));
	if (!source.contentTypes.overrides.has(`/${path}`)) {
		source.contentTypes.overrides.set(`/${path}`, CONTENT_TYPES.workbook);
		source.contentTypes.defaults.set('xml', CONTENT_TYPES.xml);
		parts.set('[Content_Types].xml', encoder.encode(buildContentTypesXml(source.contentTypes)));
	}
}
