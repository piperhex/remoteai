// Help tab dialogs: the keyboard shortcut list (fallback when the shell has no help command) and
// an honest About and Feature Status page.
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { shortcutRows } from '../shortcut-help';
import { el, fieldset, text } from './fields';
import { showDialog } from './frame';

export function openShortcutHelp(ctx: EditorContext): Promise<undefined> {
	const doc = ctx.host.ownerDocument;
	const box = el(ctx, 'div', 'xve-results');
	const table = doc.createElement('table');
	const head = table.createTHead().insertRow();
	for (const label of ['Action', 'Keys']) {
		const th = doc.createElement('th');
		th.scope = 'col';
		th.textContent = ctx.t(label);
		head.append(th);
	}
	const body = table.createTBody();
	for (const r of shortcutRows(ctx)) {
		const tr = body.insertRow();
		tr.insertCell().textContent = r.label;
		tr.insertCell().textContent = r.keys;
	}
	box.append(table);
	box.style.maxHeight = '360px';
	return showDialog<undefined>(ctx, {
		name: 'shortcut-help',
		heading: 'Keyboard Shortcuts',
		okLabel: null,
		body: box,
		wide: true,
	});
}

export const SUPPORTED_FEATURES = [
	'Cell editing with undo and redo',
	'Formulas calculated by the built-in calculation engine',
	'Number formats',
	'Conditional formatting display',
	'Tables',
	'Charts (display and basic editing)',
	'PivotChart',
	'Recommended PivotTables',
	'PivotTable Analyze and Design for editable worksheet PivotTables',
	'PivotTable label, value and Top 10 filters, calculated fields and shared caches',
	'PivotTable date fields on the rows, columns and values, Date Filters and filters on date group items',
	'WordArt styles and text transforms',
	'Worksheet shapes, text boxes, pictures, charts and groups',
	'Picture and shape formatting, sizing and alternative text',
	'Print scaling, Print Titles, worksheet backgrounds and header and footer editing',
	'Local GLB models and embedded Office files with static previews',
	'Sparklines (create, format and clear)',
	'Worksheet PivotTables with nested rows and columns, up to sixteen values and a report filter',
	'Calculated items, date report filters and timelines connected to several PivotTables',
	'Comments and notes',
	'Notes: edit, delete, show or hide, and convert to comments',
	'Check Accessibility pane with go-to and fixes',
	'Spelling, Thesaurus and Translate through host-supplied providers',
	'In-cell pictures and cached linked data cards',
	'Editing threaded comment replies',
	'Resolving and reopening comments',
	'Hyperlinks',
	'Microsoft Forms response links',
	'Data validation',
	'Sort and filter',
	'AutoFilter drop-down: value checklist with search, Text, Number and Date filters, Top 10, Above and Below Average, colour and custom criteria',
	'AutoFilter on table headers, the date-hierarchy checklist and icon filters from the menu',
	'Flash Fill, Subtotal and Consolidate',
	'Changing the workbook theme',
	'Creating @mentions',
	'Opening and saving OpenDocument spreadsheets (.ods and .fods)',
	'Opening .xls, .xla and .xlsb files and saving binary copies with supported cell value changes',
	'Editing rich text and selected cell formats in an .xlsb copy',
	'Saving supported formulas with cached results in an .xlsb copy',
	'Saving local button assignments and drawing macro links after module renames in an .xlsb copy',
	'Saving row heights, column widths, tab visibility and colors, display and calculation settings in an .xlsb copy',
	'Saving supported changes to existing unsigned VBA projects in .xls, .xla and .xlsb copies',
	'Running local VBA macros from buttons, pictures, shapes and charts after you enable macros',
	'Queries & Connections and Edit Links, refreshed with data the host supplies',
	'Freeze panes',
	'Formula auditing: Trace Precedents and Dependents, Remove Arrows, Evaluate Formula, Error Checking and Watch Window',
] as const;

export const UNSUPPORTED_FEATURES = [
	'Unmodeled PivotTable layouts, grouping, slicers and external data sources (preserved)',
	'Multiple/dynamic report filters and repeated column captions (preserved)',
	'Creating binary workbooks, adding, deleting or moving sheets in binary copies, and editing formulas or formatting in .xls or .xla copies',
	'ActiveX execution and buttons that call macros in other workbooks',
	'Interactive 3D editing and opening OLE objects in place',
	'External formula services: CUBE*, WEBSERVICE, STOCKHISTORY, RTD, IMAGE, COPILOT, TRANSLATE and DETECTLANGUAGE',
	'IMAGE requires a host image fetcher. Linked data refresh is unavailable.',
	'Authoring artistic picture effects and removing picture backgrounds',
	'The View > Window group (New Window, Arrange All, Side by Side): one window per workbook',
	'Microsoft Forms response synchronization and Microsoft Marketplace add-in execution',
	'Running Power Query (M) queries',
] as const;

function bullets(ctx: EditorContext, items: readonly string[]): HTMLUListElement {
	const list = el(ctx, 'ul');
	for (const item of items) {
		const li = el(ctx, 'li');
		li.textContent = ctx.t(item);
		list.append(li);
	}
	return list;
}

export function openFeatureStatus(ctx: EditorContext): Promise<undefined> {
	return showDialog<undefined>(ctx, {
		name: 'feature-status',
		heading: 'About and Feature Status',
		okLabel: null,
		wide: true,
		body: [
			text(
				ctx,
				'This spreadsheet editor opens, edits and saves Excel workbooks in the browser. It is not Microsoft Excel and does not support every Excel feature.',
				'xve-message',
			),
			fieldset(ctx, 'Supported', bullets(ctx, SUPPORTED_FEATURES)),
			fieldset(ctx, 'Not supported yet', bullets(ctx, UNSUPPORTED_FEATURES)),
		],
	});
}
