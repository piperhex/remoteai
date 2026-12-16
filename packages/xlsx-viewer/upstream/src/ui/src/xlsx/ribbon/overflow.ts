/**
 * Folds ribbon groups into dropdown buttons when a panel is too narrow. The folding is the shared
 * `createRibbonOverflow` of ooxml-ui; this supplies Excel's icons and command selector.
 */
import { normalizeEditorLocale, translate } from 'ooxml-core/xlsx/ui';
import { createRibbonOverflow } from '../../controls';
import { setLargeCaption } from './caption';
import { ribbonIcon } from './icons';

/** The display locale of the ribbon that holds `panel` (the ribbon root carries it). */
const localeOf = (panel: Element) =>
	normalizeEditorLocale(panel.closest<HTMLElement>('[data-editor-locale]')?.dataset.editorLocale);

/** Icon on a collapsed group's button, by the group's English label. */
export const GROUP_ICONS: Readonly<Record<string, string>> = {
	Clipboard: 'paste',
	'Drawing Tools': 'xl-addPen',
	Stencils: 'xl-ruler',
	Convert: 'xl-inkToShape',
	Replay: 'xl-inkReplay',
	Font: 'fontColor',
	Alignment: 'alignCenter',
	Number: 'numberFormat',
	Styles: 'cellStyles',
	Cells: 'insertCells',
	Editing: 'find',
	Tables: 'table',
	Illustrations: 'picture',
	Charts: 'chart',
	Links: 'link',
	'Add-ins': 'addIns',
	Sparklines: 'xl-chartLine',
	Forms: 'forms',
	Filters: 'filter',
	Comments: 'comment',
	Text: 'textBox',
	Symbols: 'symbol',
	'Page Setup': 'margins',
	'Scale to Fit': 'zoom',
	'Sheet Options': 'gridlines',
	'Function Library': 'fx',
	'Defined Names': 'nameManager',
	'Formula Auditing': 'traceArrow',
	Calculation: 'calculate',
	'Sort & Filter': 'sortFilter',
	'Data Tools': 'dataValidation',
	Proofing: 'spelling',
	Protect: 'protect',
	'Sheet View': 'view',
	'Workbook Views': 'normalView',
	Show: 'gridlines',
	Zoom: 'zoom',
	Window: 'freeze',
	Themes: 'xl-themes',
	Arrange: 'bringToFront',
	'Get & Transform Data': 'xl-getData',
	'Queries & Connections': 'xl-connections',
	Forecast: 'xl-forecast',
	Outline: 'group',
	Accessibility: 'accessibility',
	Language: 'xl-translate',
	Notes: 'comment',
	Macros: 'xl-macros',
	Help: 'help',
	Properties: 'xl-tableName',
	Tools: 'xl-convertRange',
	'Table Style Options': 'xl-formatTable',
	'Table Styles': 'formatTable',
	'Chart Styles': 'xl-chartStyles',
	'Chart Layouts': 'xl-quickLayout',
	Data: 'xl-series',
	Type: 'xl-chartType',
	'Series Options': 'xl-series',
	Delete: 'trash',
	'Current Selection': 'xl-formatCells',
	'Insert Shapes': 'shapes',
	'Shape Styles': 'quickStyles',
	'WordArt Styles': 'insertWordArt',
	Size: 'fullscreen',
	Adjust: 'xl-themeEffects',
	'Picture Styles': 'quickStyles',
	'Graphics Styles': 'quickStyles',
	'Embedded Object': 'open',
	'Create Graphic': 'xl-smartArtAddShape',
	Layouts: 'xl-smartArtLayout',
	'SmartArt Styles': 'quickStyles',
	Slicer: 'xl-slicer',
	'Slicer Styles': 'quickStyles',
	Buttons: 'xl-columnWidth',
	Timeline: 'xl-dateTime',
	Sparkline: 'xl-chartLine',
	Group: 'group',
	PivotTable: 'xl-table',
	'Active Field': 'xl-sortCustom',
	Filter: 'filter',
	Actions: 'clear',
	Calculations: 'xl-function',
	Layout: 'xl-quickLayout',
	'PivotTable Style Options': 'xl-formatTable',
	'PivotTable Styles': 'formatTable',
};

const overflow = createRibbonOverflow({
	icon: ribbonIcon,
	moreLabel: (panel) => translate(localeOf(panel), 'More'),
	groupIcons: GROUP_ICONS,
	fallbackIcon: 'select',
	ribbon: '.xve-ribbon',
	command: 'button[data-command]',
	setCaption: setLargeCaption,
	reserveCaptions: true,
	// Home folds as Excel's does: Add-ins, Editing and Cells first, then Number before Styles
	// (Excel keeps Conditional Formatting, Format as Table and Cell Styles longer), then the rest
	// from the right.
	groupPriority: (group) => {
		if (group.parentElement?.dataset.ribbonTab !== 'home') return 0;
		const label = group.dataset.label ?? '';
		if (['Add-ins', 'Editing', 'Cells'].includes(label)) return 0;
		return label === 'Number' ? 1 : 2;
	},
});

export const fitPanel = overflow.fitPanel;
export const attachRibbonOverflow = overflow.attach;
export const closeRibbonOverflow = overflow.close;
export const refitRibbon = overflow.refit;
