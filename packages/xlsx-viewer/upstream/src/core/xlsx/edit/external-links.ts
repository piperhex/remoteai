// Data > Edit Links: Change Source, Break Link, Update Values and the Startup Prompt. Each is one
// undo step. The link list lives in `workbook.dataLinks` (replaced, never mutated); Break Link also
// rewrites the formulas and names that read the link, as Excel's `Workbook.BreakLink` does.
import type { DataLinks, ExternalLink, UpdateLinksPrompt, Workbook } from '../model';
import { externalLinksOf } from '../links/external-eval';
import { startupPromptOf } from '../links/external-read';
import { isSpilledCell } from '../formula/spill';
import { mapCharts } from '../drawing-charts';
import { chartLinkPlan } from '../links/chart-links';
import { refreshedChartDrawings } from '../links/chart-cache';
import { linkDependencies } from '../links/name-dependencies';
import { rewriteSheetFormulas } from './shift-formulas';
import { afterRemoval, renumberLinks } from '../links/external-refs';
import type { EditContext } from './context';
import type { EditScope } from './history';

export const MAX_LINK_TARGET = 2048;
const UNSAFE_SCHEME = /^\s*(?:javascript|data|vbscript):/i;

export type LinkProblem =
	| 'missing'
	| 'ambiguous'
	| 'incomplete'
	| 'uncached'
	| 'target-empty'
	| 'target-too-long'
	| 'target-unsafe'
	| 'carried-refs';

const MESSAGES: Record<LinkProblem, string> = {
	missing: 'The link does not exist.',
	ambiguous: 'This link has no unique workbook source.',
	incomplete: 'Some linked sheets could not be updated. The saved values were kept.',
	uncached:
		'Update the linked values before breaking this link. Some formulas have no saved result.',
	'target-empty': 'Enter the file to link to.',
	'target-too-long': 'The address is too long.',
	'target-unsafe': 'That address cannot be used as a link source.',
	'carried-refs':
		'A chart, table or pivot cache needs this link or a later one and cannot be converted without losing data.',
};

export const linkMessage = (problem: LinkProblem): string => MESSAGES[problem];

export class LinkError extends Error {
	constructor(readonly problem: LinkProblem) {
		super(MESSAGES[problem]);
	}
}

/** Why `target` cannot be a link source, or undefined. */
export function linkTargetProblem(target: string): LinkProblem | undefined {
	const text = target.trim();
	if (!text) return 'target-empty';
	if (text.length > MAX_LINK_TARGET) return 'target-too-long';
	// eslint-disable-next-line no-control-regex
	if (/[\u0000-\u001f]/.test(text) || UNSAFE_SCHEME.test(text)) return 'target-unsafe';
	return undefined;
}

const dataLinksOf = (workbook: Workbook): DataLinks =>
	workbook.dataLinks ?? { externalLinks: [...externalLinksOf(workbook)], removedParts: [] };

function linkAt(workbook: Workbook, index: number): ExternalLink {
	const links = externalLinksOf(workbook);
	const link = Number.isInteger(index) ? links[index] : undefined;
	if (!link) throw new LinkError('missing');
	// One physical part may be referenced by more than one entry in a damaged
	// workbook. Removing or replacing it would silently change the other link.
	if (
		!link.part ||
		link.kind !== 'workbook' ||
		links.some((other, i) => i !== index && other.part === link.part)
	)
		throw new LinkError('ambiguous');
	return link;
}

function replaceLink(workbook: Workbook, index: number, next: ExternalLink): void {
	const current = dataLinksOf(workbook);
	workbook.dataLinks = {
		...current,
		externalLinks: current.externalLinks.map((link, i) => (i === index ? next : link)),
	};
}

/** Change Source: points the link at another workbook. The cached values stay until updated. */
export function changeLinkSource(ctx: EditContext, index: number, target: string): void {
	const link = linkAt(ctx.workbook, index);
	const problem = linkTargetProblem(target);
	if (problem) throw new LinkError(problem);
	const next = target.trim();
	if (next === link.target) return;
	ctx.run('Change link source', 'names', [{ kind: 'meta' }], () => {
		replaceLink(ctx.workbook, index, { ...link, target: next, targetChanged: true });
	});
}

/** Update Values: installs values read from the linked workbook and recalculates dependents. */
export function setLinkValues(
	ctx: EditContext,
	index: number,
	cache: Pick<ExternalLink, 'sheetNames' | 'sheets' | 'definedNames'>,
	now = Date.now(),
): void {
	const link = linkAt(ctx.workbook, index);
	if (cache.sheets.some((sheet) => sheet.refreshError)) throw new LinkError('incomplete');
	const next: ExternalLink = {
		...link,
		sheetNames: cache.sheetNames,
		sheets: cache.sheets,
		...(cache.definedNames ? { definedNames: cache.definedNames } : {}),
		cacheChanged: true,
		updatedAt: now,
	};
	const drawings = refreshedChartDrawings(ctx.workbook, index + 1, next);
	const scopes: EditScope[] = [{ kind: 'meta' }];
	for (const sheet of drawings.keys()) scopes.push({ kind: 'parts', sheet, parts: ['drawings'] });
	ctx.run(
		'Update links',
		'cells',
		scopes,
		() => {
			replaceLink(ctx.workbook, index, next);
			for (const [index, nextDrawings] of drawings)
				ctx.workbook.sheets[index]!.drawings = nextDrawings;
		},
		{ structural: true },
	);
}

/** The startup prompt (`workbookPr updateLinks`). */
export function setStartupPrompt(ctx: EditContext, prompt: UpdateLinksPrompt): void {
	if (startupPromptOf(ctx.workbook) === prompt) return;
	ctx.run('Startup prompt', 'view', [{ kind: 'meta' }], () => {
		ctx.workbook.dataLinks = { ...dataLinksOf(ctx.workbook), startupPrompt: prompt };
	});
}

/** What Break Link converted. */
export interface BreakLinkResult {
	/** Formula cells replaced by their values. */
	formulas: number;
	/** Defined names that read the link and now refer to `#REF!`. */
	names: number;
}

type ReadsLink = (formula: string, sheet: number) => boolean;

/** Whether any formula of the sheet reads a link, or a name that reaches one. */
function sheetTouched(workbook: Workbook, sheet: number, reads: ReadsLink): boolean {
	for (const row of workbook.sheets[sheet]?.rows.values() ?? [])
		for (const cell of row.values()) {
			const formula = cell.formula;
			if (formula === undefined) continue;
			if (formula.includes('[') || reads(formula, sheet)) return true;
		}
	return false;
}

/**
 * Break Link: replaces every formula that reads the link (directly or through a name) with its
 * cached value, points the names that read it at `#REF!`, renumbers the links after it and
 * removes the link. Charts and other parts that still read the link keep their cached data.
 */
export function breakLink(ctx: EditContext, index: number): BreakLinkResult {
	const { workbook } = ctx;
	const link = linkAt(workbook, index);
	const book = index + 1;
	const { reads: readsLink, name: linkedName } = linkDependencies(workbook, book);
	const charts = chartLinkPlan(workbook, book, readsLink);
	if (!charts) throw new LinkError('carried-refs');
	for (const [i, sheet] of workbook.sheets.entries())
		for (const row of sheet.rows.values())
			for (const cell of row.values())
				if (cell.value === null && cell.formula && readsLink(cell.formula, i))
					throw new LinkError('uncached');
	const result: BreakLinkResult = { formulas: 0, names: 0 };
	const scopes: EditScope[] = [{ kind: 'meta' }];
	workbook.sheets.forEach((_, sheet) => {
		if (sheetTouched(workbook, sheet, readsLink)) scopes.push({ kind: 'sheet', sheet });
		else
			scopes.push({
				kind: 'parts',
				sheet,
				parts: [
					'drawings',
					'tables',
					'pivotTables',
					'conditionalFormats',
					'dataValidations',
					'hyperlinks',
					'preserved',
				],
			});
	});
	const renumber = afterRemoval(book);
	ctx.run(
		'Break link',
		'cells',
		scopes,
		() => {
			workbook.sheets.forEach((sheet, sheetIndex) => {
				// The chart plan changes reference sources to literals. Renumber
				// the other metadata separately so no formula is shifted twice.
				if (charts.size)
					sheet.drawings = sheet.drawings.map((drawing) =>
						mapCharts(drawing, (chart) => charts.get(chart) ?? chart),
					);
				rewriteSheetFormulas(
					sheet,
					(formula) =>
						readsLink(formula, sheetIndex) ? '#REF!' : renumberLinks(formula, renumber),
					[],
					false,
				);
				for (const row of sheet.rows.values())
					for (const cell of row.values()) {
						const formula = cell.formula;
						if (formula === undefined) continue;
						if (readsLink(formula, sheetIndex)) {
							delete cell.formula;
							delete cell.arrayRange;
							delete cell.legacyFormula;
							delete cell.dynamicArray;
							result.formulas++;
						} else {
							const next = renumberLinks(formula, renumber);
							if (next !== formula) cell.formula = next;
						}
					}
				// Values a converted spill formula wrote stay as plain values.
				for (const row of sheet.rows.values())
					for (const cell of row.values()) {
						if (!isSpilledCell(cell)) continue;
						const anchor = sheet.rows.get(cell.spillAnchor.row)?.get(cell.spillAnchor.col);
						if (!anchor || anchor.formula === undefined)
							delete (cell as { spillAnchor?: unknown }).spillAnchor;
					}
			});
			for (const name of workbook.definedNames) {
				if (linkedName(name.name, name.localSheet)) {
					if (name.formula !== '#REF!') result.names++;
					name.formula = '#REF!';
				} else name.formula = renumberLinks(name.formula, renumber);
			}
			const current = dataLinksOf(workbook);
			workbook.dataLinks = {
				...current,
				externalLinks: current.externalLinks.flatMap((other, i) => {
					if (i === index) return [];
					if (i < index || !other.definedNames) return [other];
					let changed = false;
					const definedNames = other.definedNames.map((entry) => {
						if (!entry.refersTo) return entry;
						const refersTo = renumberLinks(entry.refersTo, (id) => (id === i + 1 ? i : undefined));
						if (refersTo === entry.refersTo) return entry;
						changed = true;
						return { ...entry, refersTo, changed: true as const };
					});
					return [changed ? { ...other, definedNames } : other];
				}),
				removedParts: link.part ? [...current.removedParts, link.part] : current.removedParts,
			};
		},
		{ structural: true },
	);
	return result;
}
