// Review > Check Accessibility: the Accessibility pane. It lists the workbook's findings in
// Excel's three sections (errors, warnings, tips), goes to each and offers the fix where the
// model has one. The scan is the core's `checkAccessibility`; this file words and wires it.
import {
	cellView,
	checkAccessibility,
	formatAddress,
	formatRange,
	type AccessibilityIssue,
	type AccessibilitySeverity,
	type CellAddress,
	type Worksheet,
} from 'ooxml-core/xlsx';
import { readableTextColor } from 'ooxml-core/color';
import { sheetLocked, type EditorContext } from 'ooxml-core/xlsx/ui';
import { setDrawingSelection } from './drawing-selection';

const SECTIONS: readonly AccessibilitySeverity[] = ['error', 'warning', 'tip'];

function place(ctx: EditorContext, issue: AccessibilityIssue): string {
	const { location: at, sheetName } = issue;
	const where =
		at.kind === 'cell'
			? formatAddress(at.at)
			: at.kind === 'range' || at.kind === 'table'
				? formatRange(at.range)
				: '';
	return where ? `${sheetName}!${where}` : sheetName || ctx.t('Sheet');
}

function message(ctx: EditorContext, issue: AccessibilityIssue): string {
	const name = issue.subject ?? '';
	const spot = place(ctx, issue);
	switch (issue.rule) {
		case 'missing-alt-text':
			return ctx.t('Missing alt text: {name} ({place})', {
				name: name || ctx.t('Object'),
				place: spot,
			});
		case 'no-header-row':
			return ctx.t('No header row specified: {name} ({place})', { name, place: spot });
		case 'merged-cells':
			return ctx.t('Merged cells: {place}', { place: spot });
		case 'default-sheet-name':
			return ctx.t('Default sheet name: {name}', { name });
		case 'low-contrast':
			return ctx.t('Hard-to-read text contrast: {name} ({place})', { name, place: spot });
		case 'unclear-hyperlink':
			return ctx.t('Unclear hyperlink text: {name} ({place})', { name, place: spot });
		case 'hidden-sheet':
			return ctx.t('Hidden sheet: {name}', { name });
		case 'reading-order':
			return ctx.t('Check reading order: {name}', { name });
	}
}

function fixLabel(ctx: EditorContext, issue: AccessibilityIssue): string | undefined {
	switch (issue.rule) {
		case 'missing-alt-text':
			return ctx.t('Add Alt Text');
		case 'no-header-row':
			return ctx.t('Turn On Header Row');
		case 'merged-cells':
			return ctx.t('Unmerge Cells');
		case 'default-sheet-name':
			return ctx.t('Rename Sheet');
		case 'low-contrast':
			return ctx.t('Use Readable Text Color');
		default:
			return undefined;
	}
}

function goTo(ctx: EditorContext, issue: AccessibilityIssue): void {
	if (ctx.activeSheet() !== issue.sheet) ctx.setActiveSheet(issue.sheet);
	const { location } = issue;
	let to: CellAddress | undefined;
	if (location.kind === 'cell') to = location.at;
	else if (location.kind === 'range' || location.kind === 'table') to = location.range.start;
	if (location.kind === 'drawing') {
		const drawing = ctx.workbook()?.sheets[issue.sheet]?.drawings[location.index];
		setDrawingSelection(ctx, [location.index]);
		if (drawing) ctx.grid()?.scrollTo(drawing.anchor.from);
		return;
	}
	if (!to) return;
	const range =
		location.kind === 'range' || location.kind === 'table'
			? location.range
			: { start: to, end: to };
	ctx.selection.set({ active: to, anchor: to, ranges: [range] });
	ctx.grid()?.scrollTo(to);
}

function canFix(ctx: EditorContext, issue: AccessibilityIssue): boolean {
	if (ctx.readOnly() || !ctx.session()) return false;
	if (issue.rule === 'default-sheet-name') return !ctx.workbook()?.structureLocked;
	if (issue.location.kind === 'sheet') return false;
	const sheet = ctx.workbook()?.sheets[issue.sheet];
	if (issue.rule === 'missing-alt-text') {
		const drawing =
			issue.location.kind === 'drawing' ? sheet?.drawings[issue.location.index] : undefined;
		return (
			!!drawing &&
			(drawing.kind === 'image' || (drawing.kind === 'unsupported' && !!drawing.shape)) &&
			!sheetLocked(ctx, 'objects')
		);
	}
	return !sheet?.protection?.sheet;
}

async function fix(ctx: EditorContext, issue: AccessibilityIssue): Promise<void> {
	const session = ctx.session();
	const sheet: Worksheet | undefined = session?.workbook.sheets[issue.sheet];
	if (!session || !sheet) return;
	const { location } = issue;
	switch (issue.rule) {
		case 'missing-alt-text':
			if (location.kind !== 'drawing') return;
			goTo(ctx, issue);
			await ctx.commands.run('drawing.alt-text');
			return;
		case 'no-header-row':
			if (location.kind === 'table')
				session.updateTable(issue.sheet, location.name, { headerRow: true });
			return;
		case 'merged-cells':
			if (location.kind === 'range') session.unmerge(issue.sheet, location.range);
			return;
		case 'low-contrast': {
			if (location.kind !== 'cell') return;
			const view = cellView(session.workbook, issue.sheet, location.at.row, location.at.col);
			const fill = view.fill && 'background' in view.fill ? view.fill.background : '#ffffff';
			const rgb = readableTextColor(fill).replace('#', '').toUpperCase();
			session.applyStyle(issue.sheet, [{ start: location.at, end: location.at }], {
				font: { color: { rgb: `FF${rgb}` } },
			});
			return;
		}
		case 'default-sheet-name':
			await ctx.dialogs.open('rename-sheet', issue.sheet);
			return;
		default:
			return;
	}
}

export function createAccessibilityPane(ctx: EditorContext, element: HTMLElement) {
	const doc = element.ownerDocument;
	let opener: Element | null = null;
	const heading = doc.createElement('h2');
	const close = doc.createElement('button');
	close.type = 'button';
	close.className = 'xve-icon-button';
	close.textContent = '×';
	const header = doc.createElement('header');
	header.append(heading, close);
	const list = doc.createElement('div');
	element.append(header, list);
	function dismiss() {
		element.hidden = true;
		ctx.requestRender();
		if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
		else ctx.grid()?.focus();
		opener = null;
	}
	close.addEventListener('click', dismiss);
	element.addEventListener('keydown', (event) => {
		if (event.key !== 'Escape' || event.defaultPrevented) return;
		event.preventDefault();
		event.stopPropagation();
		dismiss();
	});
	// The list, report and timer of the last scan.
	let issues: AccessibilityIssue[] = [];
	let truncated = false;
	let dirty = true;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const rescan = () => {
		const workbook = ctx.workbook();
		const report = workbook
			? checkAccessibility(workbook, { maxCells: 50_000 })
			: { issues: [], truncated: false };
		issues = report.issues;
		truncated = report.truncated;
		dirty = false;
		timer = undefined;
		render();
	};
	ctx.onModelChange(() => {
		if (element.hidden) return;
		dirty = true;
		timer ??= setTimeout(rescan, 250);
	});

	let signature = '';
	function render() {
		if (element.hidden) return;
		const locale = ctx.locale();
		const title = ctx.t('Accessibility');
		heading.textContent = title;
		element.setAttribute('aria-label', title);
		close.setAttribute('aria-label', ctx.t('Close'));
		const next = JSON.stringify([locale, issues, truncated, ctx.readOnly()]);
		if (next === signature) return;
		signature = next;
		const focusedIndex = (doc.activeElement as HTMLElement | null)?.dataset?.['issue'];
		const children: HTMLElement[] = [];
		const intro = doc.createElement('p');
		intro.textContent = issues.length
			? ctx.t('Inspection Results')
			: ctx.t('No accessibility issues found. Anyone should be able to read your workbook.');
		intro.setAttribute('role', 'status');
		children.push(intro);
		for (const severity of SECTIONS) {
			const items = issues.filter((issue) => issue.severity === severity);
			if (!items.length) continue;
			const section = doc.createElement('section');
			section.dataset['severity'] = severity;
			const h3 = doc.createElement('h3');
			h3.textContent =
				severity === 'error'
					? ctx.t('Errors ({count})', { count: items.length })
					: severity === 'warning'
						? ctx.t('Warnings ({count})', { count: items.length })
						: ctx.t('Tips ({count})', { count: items.length });
			const ul = doc.createElement('ul');
			ul.className = 'xve-a11y-list';
			for (const issue of items) {
				const index = issues.indexOf(issue);
				const li = doc.createElement('li');
				const go = doc.createElement('button');
				go.type = 'button';
				go.dataset['issue'] = String(index);
				go.dataset['rule'] = issue.rule;
				go.textContent = message(ctx, issue);
				go.title = ctx.t('Go To');
				go.addEventListener('click', () => goTo(ctx, issue));
				li.append(go);
				const label = fixLabel(ctx, issue);
				if (label) {
					const apply = doc.createElement('button');
					apply.type = 'button';
					apply.dataset['fix'] = String(index);
					apply.textContent = label;
					apply.disabled = !canFix(ctx, issue);
					if (apply.disabled)
						apply.title = ctx.t(
							ctx.readOnly()
								? 'Read-only'
								: issue.rule === 'missing-alt-text'
									? 'Select a picture or shape to add alt text.'
									: 'This sheet or workbook is protected.',
						);
					apply.addEventListener('click', () => void fix(ctx, issue));
					li.append(apply);
				}
				ul.append(li);
			}
			section.append(h3, ul);
			children.push(section);
		}
		if (truncated) {
			const note = doc.createElement('p');
			note.textContent = ctx.t(
				'Some results are not listed. Fix the ones shown, then the pane checks again.',
			);
			children.push(note);
		}
		list.replaceChildren(...children);
		if (focusedIndex !== undefined)
			list.querySelector<HTMLElement>(`[data-issue="${focusedIndex}"]`)?.focus();
	}

	return {
		refresh: () => {
			if (!element.hidden && dirty && timer === undefined) rescan();
			else render();
		},
		toggle(trigger: Element | null) {
			if (!element.hidden) return dismiss();
			opener = trigger;
			element.hidden = false;
			dirty = true;
			rescan();
			(list.querySelector<HTMLElement>('button') ?? close).focus();
			ctx.requestRender();
		},
	};
}
