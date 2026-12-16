import { html, nothing, type PropertyValues, type TemplateResult } from 'lit';
import { OfficeElement, controlStyles, definer } from '../../controls';
import { moduleGlyph, vbaGlyph } from '../icons';
import { vbaTranslator, vbaUiStrings, type VbaUiStrings } from '../strings/index';
import type { VbaEditorProject } from '../types';
import css from './project-tree.css?raw';
import { placeRows, treeRows, treeWindow, ROOT, type Row } from './tree-rows';

/** The tree's events: `{ module }` (a module id). */
export const VBA_TREE_EVENTS = {
	select: 'office-vba-module-select',
	open: 'office-vba-module-open',
} as const;

/** Default row height in pixels until a drawn row is measured. */
const ROW_HEIGHT = 24;

/**
 * `<office-ui-vba-project-tree>`: the Project Explorer. The project is the root; under it a
 * folder per `project.groups` entry that has modules (the host names them: "Microsoft Excel
 * Objects", "Modules"...), then the modules. A WAI-ARIA tree with one Tab stop: Up and Down walk
 * the visible rows, Right opens a folder or enters it, Left closes it or goes to its parent, Home
 * and End jump. A click or moving onto a module selects it (`office-vba-module-select`); Enter or
 * a double click opens its code (`office-vba-module-open`), or opens and closes a folder, as does
 * a click on its arrow. Only the rows in view are drawn, so a project of thousands of modules
 * scrolls and walks as fast as a small one. A locked project shows the root alone.
 */
export class OfficeUiVbaProjectTree extends OfficeElement {
	static override styles = controlStyles(css);
	static override properties = {
		project: { attribute: false },
		selected: { type: String },
		locale: { type: String },
		strings: { attribute: false },
		collapsed: { state: true },
		focusId: { state: true },
	};
	declare project: VbaEditorProject | null;
	declare selected: string;
	declare locale: string;
	declare strings: Partial<VbaUiStrings> | null;
	declare collapsed: ReadonlySet<string>;
	declare focusId: string;
	private rowHeight = ROW_HEIGHT;
	private drawn = { from: 0, to: 0 };

	constructor() {
		super();
		this.project = null;
		this.selected = '';
		this.locale = '';
		this.strings = null;
		this.collapsed = new Set();
		this.focusId = '';
		this.addEventListener('scroll', () => this.onScroll());
	}

	private rows(): Row[] {
		return treeRows(this.project, this.collapsed);
	}

	private toggle(id: string, open: boolean): void {
		const next = new Set(this.collapsed);
		if (open) next.delete(id);
		else next.add(id);
		this.collapsed = next;
	}

	private moveTo(row: Row | undefined, rows: readonly Row[]): void {
		if (!row) return;
		// Bring the row into view first, so it is among the drawn rows when focus moves.
		const index = rows.indexOf(row);
		const top = index * this.rowHeight;
		if (top < this.scrollTop) this.scrollTop = top;
		else if (top + this.rowHeight > this.scrollTop + this.clientHeight)
			this.scrollTop = top + this.rowHeight - this.clientHeight;
		this.focusId = row.id;
		this.requestUpdate();
		this.rowElement(row.id)?.focus();
		if (row.module && row.module.id !== this.selected) {
			this.selected = row.module.id;
			this.fire(VBA_TREE_EVENTS.select, { module: row.module.id });
		}
	}

	/** A drawn row by id (compared, not put in a selector: an id may hold any character). */
	private rowElement(id: string): HTMLElement | undefined {
		return [...this.renderRoot.querySelectorAll<HTMLElement>('[data-row]')].find(
			(item) => item.dataset.row === id,
		);
	}

	/** Enter or a double click: open a module's code, or open or close a folder. */
	private activate(row: Row, open: boolean): void {
		if (row.module) this.fire(VBA_TREE_EVENTS.open, { module: row.module.id });
		else if (row.expandable) this.toggle(row.id, !open);
	}

	private onKey(event: KeyboardEvent): void {
		const rows = this.rows();
		const current = this.current(rows);
		const at = Math.max(
			0,
			rows.findIndex((row) => row.id === current),
		);
		const row = rows[at];
		if (!row) return;
		const open = row.expandable && !this.collapsed.has(row.id);
		const page = Math.max(1, Math.floor(this.clientHeight / this.rowHeight) - 1);
		const moves: Record<string, Row | undefined> = {
			ArrowDown: rows[at + 1],
			ArrowUp: rows[at - 1],
			PageDown: rows[Math.min(rows.length - 1, at + page)],
			PageUp: rows[Math.max(0, at - page)],
			Home: rows[0],
			End: rows.at(-1),
		};
		if (Object.hasOwn(moves, event.key)) this.moveTo(moves[event.key], rows);
		else if (event.key === 'ArrowRight') {
			if (row.expandable && !open) this.toggle(row.id, true);
			else if (open) this.moveTo(rows[at + 1], rows);
		} else if (event.key === 'ArrowLeft') {
			if (open) this.toggle(row.id, false);
			else
				this.moveTo(
					rows.find((item) => item.id === row.parent),
					rows,
				);
		} else if (event.key === 'Enter') this.activate(row, open);
		else return;
		event.preventDefault();
	}

	private onScroll(): void {
		const count = this.rows().length;
		const wanted = treeWindow(this.scrollTop, this.clientHeight, this.rowHeight, count);
		if (wanted.from < this.drawn.from || wanted.to > this.drawn.to) this.requestUpdate();
	}

	/** The row that holds the Tab stop: the focused one, else the selected module, else the root. */
	private current(rows: readonly Row[]): string {
		if (rows.some((row) => row.id === this.focusId)) return this.focusId;
		const selected = `module-${this.selected}`;
		return rows.some((row) => row.id === selected) ? selected : ROOT;
	}

	private label(row: Row): { text: string; icon: TemplateResult } {
		const project = this.project!;
		if (row.module) return { text: row.module.name, icon: moduleGlyph(row.module.kind) };
		if (row.id === ROOT) {
			const text = project.document ? `${project.name} (${project.document})` : project.name;
			return { text, icon: vbaGlyph('project') };
		}
		const kind = row.id.slice('group-'.length);
		const group = project.groups.find((item) => item.kind === kind);
		return { text: group?.label ?? kind, icon: vbaGlyph('folder') };
	}

	protected override updated(changed: PropertyValues<this>): void {
		// A module selected from outside (the editor opening one) is scrolled into view.
		if (changed.has('selected') && this.selected) {
			const index = this.rows().findIndex((row) => row.module?.id === this.selected);
			const top = index * this.rowHeight;
			if (
				index >= 0 &&
				(top < this.scrollTop || top + this.rowHeight > this.scrollTop + this.clientHeight)
			)
				this.scrollTop = Math.max(0, top - Math.floor(this.clientHeight / 3));
		}
		const first = this.renderRoot.querySelector<HTMLElement>('[role="treeitem"]');
		const height = first?.getBoundingClientRect().height ?? 0;
		if (height > 0 && Math.abs(height - this.rowHeight) > 0.5) {
			this.rowHeight = height;
			this.requestUpdate();
		}
	}

	protected override render() {
		const t = vbaTranslator(vbaUiStrings(this.locale, this.strings));
		const rows = this.rows();
		const tabStop = this.current(rows);
		const placed = placeRows(rows);
		const focusIndex = rows.findIndex((row) => row.id === tabStop);
		const { from, to } = treeWindow(this.scrollTop, this.clientHeight, this.rowHeight, rows.length);
		this.drawn = { from, to };
		const above = from * this.rowHeight;
		const below = (rows.length - to) * this.rowHeight;
		// The Tab stop is always drawn (in its place, out of the flow when scrolled away), so Tab
		// reaches the tree wherever it is scrolled.
		const shown = placed.slice(from, to);
		const away =
			focusIndex >= 0 && (focusIndex < from || focusIndex >= to) ? placed[focusIndex] : null;
		if (away) shown.push(away);
		return html`<div
			role="tree"
			aria-label=${t('projectTree')}
			style=${`padding-block: calc(${above}px + var(--office-space-1)) calc(${below}px + var(--office-space-1))`}
			@keydown=${this.onKey}
			>${shown.map(({ row, level, size, position }) => {
				const open = row.expandable && !this.collapsed.has(row.id);
				const { text, icon } = this.label(row);
				return html`<div
					role="treeitem"
					data-row=${row.id}
					aria-level=${level}
					aria-setsize=${size}
					aria-posinset=${position}
					aria-expanded=${row.expandable ? String(open) : nothing}
					aria-selected=${row.module ? String(row.module.id === this.selected) : nothing}
					tabindex=${row.id === tabStop ? '0' : '-1'}
					class=${row === away?.row ? 'item row away' : 'item row'}
					style=${`padding-inline-start: calc(${level - 1} * 1.25rem + 0.25rem)${
						row === away?.row
							? `; top: calc(${focusIndex * this.rowHeight}px + var(--office-space-1))`
							: ''
					}`}
					@focus=${() => (this.focusId = row.id)}
					@click=${() => this.moveTo(row, rows)}
					@dblclick=${() => this.activate(row, open)}
					><span
						class="twisty"
						aria-hidden="true"
						@click=${(event: Event) => {
							if (!row.expandable) return;
							event.stopPropagation();
							this.toggle(row.id, !open);
							this.moveTo(row, this.rows());
						}}
						>${row.expandable ? (open ? '▾' : '▸') : ''}</span
					>${icon}<span class="label">${text}</span>${
						row.id === ROOT && this.project?.locked
							? html`<span class="locked">${t('lockedTitle')}</span>`
							: nothing
					}</div
				>`;
			})}</div
		>`;
	}
}

export const defineVbaProjectTree = definer(
	'office-ui-vba-project-tree',
	() => OfficeUiVbaProjectTree,
);
