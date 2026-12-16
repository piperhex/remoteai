// Review > Check Accessibility: the workbook's accessibility findings, DOM-free. Each finding names
// its rule, its severity (error, warning or tip, the three sections of Excel's Accessibility pane)
// and where it is, so the UI can go to it and offer the fix. The wording is the UI's.
import { contrastRatio, WCAG_TEXT_CONTRAST } from '../../color/contrast';
import type { CellAddress, CellRange } from '../address';
import { forEachCell } from '../cells';
import { cellView, effectiveStyleId } from '../layout/cell-view';
import { cellKey } from '../address';
import { styleAt } from '../styles';
import type { Hyperlink, Workbook, Worksheet } from '../model';

export type AccessibilitySeverity = 'error' | 'warning' | 'tip';

export type AccessibilityRule =
	| 'missing-alt-text'
	| 'no-header-row'
	| 'merged-cells'
	| 'default-sheet-name'
	| 'low-contrast'
	| 'unclear-hyperlink'
	| 'hidden-sheet'
	| 'reading-order';

export type AccessibilityLocation =
	| { kind: 'sheet' }
	| { kind: 'cell'; at: CellAddress }
	| { kind: 'range'; range: CellRange }
	| { kind: 'drawing'; index: number }
	| { kind: 'table'; name: string; range: CellRange };

export interface AccessibilityIssue {
	rule: AccessibilityRule;
	severity: AccessibilitySeverity;
	sheet: number;
	sheetName: string;
	location: AccessibilityLocation;
	/** What the object is called (a drawing's name, a table's name, the offending text). */
	subject?: string;
}

export interface AccessibilityCheckOptions {
	/** Findings kept per rule and sheet (default 100); the rest are counted in `truncated`. */
	maxPerRule?: number;
	/** Cells scanned for contrast and links in all (default 250000). */
	maxCells?: number;
}

export interface AccessibilityReport {
	issues: AccessibilityIssue[];
	/** A rule hit its limit on some sheet, or the cell scan stopped early. */
	truncated: boolean;
}

const DEFAULT_SHEET = /^(sheet|blad|feuil|hoja|tabelle|工作表)\s*\d+$/iu;
const UNCLEAR_LINK = /^(click here|here|link|read more|more|this|this link|click)$/iu;
const URL_TEXT = /^(https?:\/\/|www\.|mailto:)/iu;

const severityOf: Record<AccessibilityRule, AccessibilitySeverity> = {
	'missing-alt-text': 'error',
	'no-header-row': 'error',
	'merged-cells': 'warning',
	'default-sheet-name': 'warning',
	'low-contrast': 'warning',
	'unclear-hyperlink': 'warning',
	'hidden-sheet': 'tip',
	'reading-order': 'tip',
};

function drawingAlt(drawing: Worksheet['drawings'][number]): string | undefined | null {
	switch (drawing.kind) {
		case 'image':
		case 'chart':
		case 'ink':
			return drawing.description;
		case 'unsupported':
			// A shape the painter draws keeps its alt text on the shape; other frames (SmartArt, forms)
			// give none the model reads, so they are not reported as missing.
			return drawing.shape ? (drawing.shape.description ?? '') : null;
		default:
			return null;
	}
}

/** Hyperlinked cells by key (small links) and the links too large to index. */
function linkIndex(links: readonly Hyperlink[]): {
	cells: Set<number>;
	large: readonly Hyperlink[];
} {
	const cells = new Set<number>();
	const large: Hyperlink[] = [];
	for (const link of links) {
		const { start, end } = link.range;
		if ((end.row - start.row + 1) * (end.col - start.col + 1) > 4096) {
			large.push(link);
			continue;
		}
		for (let r = start.row; r <= end.row; r++)
			for (let c = start.col; c <= end.col; c++) cells.add(cellKey(r, c));
	}
	return { cells, large };
}

/** Scans the workbook for what Excel's Accessibility Checker reports (errors, warnings, tips). */
export function checkAccessibility(
	workbook: Workbook,
	options: AccessibilityCheckOptions = {},
): AccessibilityReport {
	const maxPerRule = options.maxPerRule ?? 100;
	let budget = options.maxCells ?? 250_000;
	const issues: AccessibilityIssue[] = [];
	let truncated = false;
	workbook.sheets.forEach((sheet, index) => {
		const counts = new Map<AccessibilityRule, number>();
		const add = (
			rule: AccessibilityRule,
			location: AccessibilityLocation,
			subject?: string,
		): void => {
			const n = counts.get(rule) ?? 0;
			if (n >= maxPerRule) {
				truncated = true;
				return;
			}
			counts.set(rule, n + 1);
			issues.push({
				rule,
				severity: severityOf[rule],
				sheet: index,
				sheetName: sheet.name,
				location,
				...(subject ? { subject } : {}),
			});
		};
		if (DEFAULT_SHEET.test(sheet.name.trim()))
			add('default-sheet-name', { kind: 'sheet' }, sheet.name);
		if (sheet.state !== 'visible') add('hidden-sheet', { kind: 'sheet' }, sheet.name);
		sheet.drawings.forEach((drawing, i) => {
			if ('hidden' in drawing && drawing.hidden) return;
			const alt = drawingAlt(drawing);
			if (alt !== null && !alt?.trim())
				add(
					'missing-alt-text',
					{ kind: 'drawing', index: i },
					'name' in drawing ? drawing.name : undefined,
				);
		});
		if (sheet.drawings.length > 1) add('reading-order', { kind: 'sheet' }, sheet.name);
		for (const table of sheet.tables)
			if (!table.headerRow)
				add('no-header-row', { kind: 'table', name: table.name, range: table.range }, table.name);
		for (const merge of sheet.merges) add('merged-cells', { kind: 'range', range: merge });
		if (budget <= 0) {
			truncated = true;
			return;
		}
		const links = linkIndex(sheet.hyperlinks);
		const linked = (row: number, col: number) =>
			links.cells.has(cellKey(row, col)) ||
			links.large.some(
				(l) =>
					row >= l.range.start.row &&
					row <= l.range.end.row &&
					col >= l.range.start.col &&
					col <= l.range.end.col,
			);
		forEachCell(sheet, (cell, row, col) => {
			if (budget-- <= 0) {
				truncated = true;
				return;
			}
			if (typeof cell.value !== 'string' || !cell.value.trim()) return;
			if (linked(row, col)) {
				const text = cell.value.trim();
				if (UNCLEAR_LINK.test(text) || URL_TEXT.test(text))
					add('unclear-hyperlink', { kind: 'cell', at: { row, col } }, text);
			}
			// Default black text on no fill passes; only styled cells need resolving.
			const style = styleAt(workbook, effectiveStyleId(sheet, row, col));
			if (!style.font?.color && !style.fill) return;
			const view = cellView(workbook, index, row, col);
			// A gradient or pattern has no single background; no fill is the white page.
			const fill = !view.fill
				? '#ffffff'
				: 'background' in view.fill
					? view.fill.background
					: undefined;
			if (fill === undefined) return;
			const ratio = contrastRatio(view.font.color, fill);
			if (ratio !== undefined && ratio < WCAG_TEXT_CONTRAST)
				add('low-contrast', { kind: 'cell', at: { row, col } }, cell.value.slice(0, 40));
		});
	});
	return { issues, truncated };
}
