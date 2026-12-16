// meta.xml and settings.xml of an OpenDocument Spreadsheet: document properties, the active sheet
// and each sheet's frozen panes and grid lines.
import type { Workbook, WorkbookProperties } from '../model';
import { NS, attr, is, kids } from './odf';

const text = (parent: Element, ns: string, local: string): string | undefined => {
	const value = kids(parent)
		.find((e) => is(e, ns, local))
		?.textContent?.trim();
	return value || undefined;
};

/** ODF dates have no zone; the model keeps W3CDTF, so a bare time is read as UTC. */
const zoned = (value: string | undefined): string | undefined =>
	value && !/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? `${value}Z` : value;

/** The document properties of the `office:meta` element (or a `meta.xml` root holding one). */
export function readMeta(root: Element): WorkbookProperties {
	const meta = kids(root).find((e) => is(e, NS.office, 'meta')) ?? root;
	const out: WorkbookProperties = {};
	const set = <K extends keyof WorkbookProperties>(key: K, value: WorkbookProperties[K]) => {
		if (value !== undefined) out[key] = value;
	};
	set('title', text(meta, NS.dc, 'title'));
	set('subject', text(meta, NS.dc, 'subject'));
	set('description', text(meta, NS.dc, 'description'));
	set('creator', text(meta, NS.dc, 'creator') ?? text(meta, NS.meta, 'initial-creator'));
	set('created', zoned(text(meta, NS.meta, 'creation-date')));
	set('modified', zoned(text(meta, NS.dc, 'date')));
	const keywords = kids(meta)
		.filter((e) => is(e, NS.meta, 'keyword'))
		.map((e) => e.textContent?.trim())
		.filter(Boolean);
	if (keywords.length) set('keywords', keywords.join(', '));
	return out;
}

type Items = Map<string, string>;

function itemsOf(parent: Element): Items {
	const items: Items = new Map();
	for (const el of kids(parent))
		if (is(el, NS.config, 'config-item'))
			items.set(attr(el, NS.config, 'name') ?? '', el.textContent ?? '');
	return items;
}

const named = (parent: Element, name: string): Element | undefined =>
	kids(parent).find((e) => attr(e, NS.config, 'name') === name);

/** Applies the view settings (`ooo:view-settings`) to `workbook`. */
export function readSettings(root: Element, workbook: Workbook): void {
	const settings = kids(root).find((e) => is(e, NS.office, 'settings')) ?? root;
	const views = kids(settings)
		.filter((e) => is(e, NS.config, 'config-item-set'))
		.map((set) =>
			attr(set, NS.config, 'name') === 'ooo:view-settings' ? named(set, 'Views') : undefined,
		)
		.find(Boolean);
	const view = views && kids(views).find((e) => is(e, NS.config, 'config-item-map-entry'));
	if (!view) return;
	const top = itemsOf(view);
	const active = top.get('ActiveTable');
	const index = workbook.sheets.findIndex((s) => s.name === active);
	if (index >= 0) workbook.activeSheet = index;
	const showGrid = top.get('ShowGrid');
	const tables = named(view, 'Tables');
	for (const entry of kids(tables)) {
		const sheet = workbook.sheets.find((s) => s.name === attr(entry, NS.config, 'name'));
		if (!sheet) continue;
		const items = itemsOf(entry);
		if (showGrid === 'false') sheet.view.showGridLines = false;
		const cols =
			items.get('HorizontalSplitMode') === '2' ? Number(items.get('HorizontalSplitPosition')) : 0;
		const rows =
			items.get('VerticalSplitMode') === '2' ? Number(items.get('VerticalSplitPosition')) : 0;
		if (
			Number.isInteger(cols) &&
			Number.isInteger(rows) &&
			(cols > 0 || rows > 0) &&
			cols >= 0 &&
			rows >= 0 &&
			cols < 16384 &&
			rows < 1048576
		)
			sheet.view.freeze = { rows, cols };
		const zoom = Number(items.get('ZoomValue'));
		if (Number.isFinite(zoom) && zoom >= 10 && zoom <= 400) sheet.view.zoom = zoom;
	}
}
