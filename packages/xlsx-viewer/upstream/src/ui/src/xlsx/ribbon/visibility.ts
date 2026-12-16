/**
 * Applies `hiddenActions` (command ids) to the rendered ribbon: hidden controls disappear, and so
 * do menus whose every command is hidden, groups and tabs left empty.
 */
import { setTabHidden } from 'ooxml-core/xlsx/ui';

const HIDDEN = 'data-xve-hidden';
const CONTROLS = '[data-command], .ribbon-menu-button';

interface ControlEntry {
	readonly control: HTMLElement;
	readonly id: string | undefined;
	readonly menu: readonly string[] | undefined;
	readonly holder: HTMLElement | undefined;
	hidden: boolean | undefined;
}

interface ContainerEntry {
	readonly node: HTMLElement;
	readonly controls: readonly HTMLElement[];
}

interface PanelEntry {
	readonly tabId: string;
	readonly controls: readonly HTMLElement[];
}

/**
 * Cached DOM view of a ribbon's controls/stacks/groups/panels so repeated refreshes skip
 * `querySelectorAll` walks and DOM writes whenever `isHidden` results have not changed.
 */
export class RibbonVisibilityCache {
	#root: HTMLElement;
	#controls: ControlEntry[] = [];
	#stacks: ContainerEntry[] = [];
	#groups: ContainerEntry[] = [];
	#panels: PanelEntry[] = [];
	#dirty = true;

	constructor(root: HTMLElement) {
		this.#root = root;
	}

	invalidate(): void {
		this.#dirty = true;
	}

	#collect(): void {
		const root = this.#root;
		this.#controls = [];
		for (const control of root.querySelectorAll<HTMLElement>(`.ribbon-panel ${CONTROLS}`)) {
			const id = control.dataset.command;
			const menu = control.dataset.menuCommands?.split(' ').filter(Boolean);
			const rawHolder =
				control.closest<HTMLElement>('.ribbon-labelled-select') ??
				control.closest<HTMLElement>('.ribbon-split, .ribbon-combo');
			const holder =
				rawHolder && rawHolder.querySelector('[data-command]') === control ? rawHolder : undefined;
			this.#controls.push({ control, id, menu, holder, hidden: undefined });
		}
		const nonLaunchers = (node: Element): HTMLElement[] =>
			[...node.querySelectorAll<HTMLElement>(CONTROLS)].filter(
				(control) => !control.hasAttribute('data-launcher'),
			);
		this.#stacks = [...root.querySelectorAll<HTMLElement>('.ribbon-stack')].map((node) => ({
			node,
			controls: nonLaunchers(node),
		}));
		this.#groups = [...root.querySelectorAll<HTMLElement>('.ribbon-group')].map((node) => ({
			node,
			controls: nonLaunchers(node),
		}));
		this.#panels = [...root.children]
			.filter((node): node is HTMLElement => node.classList.contains('ribbon-panel'))
			.map((panel) => ({
				tabId: panel.dataset.tab ?? '',
				controls: nonLaunchers(panel),
			}));
		this.#dirty = false;
	}

	apply(isHidden: (id: string) => boolean): void {
		const rebuilt = this.#dirty;
		if (rebuilt) this.#collect();
		let changed = rebuilt;
		for (let i = 0; i < this.#controls.length; i++) {
			const entry = this.#controls[i]!;
			const hide = entry.id
				? isHidden(entry.id)
				: Boolean(entry.menu?.length && entry.menu.every(isHidden));
			if (entry.hidden === hide) continue;
			entry.hidden = hide;
			changed = true;
			entry.control.toggleAttribute(HIDDEN, hide);
			entry.holder?.toggleAttribute(HIDDEN, hide);
		}
		if (!changed) return;
		const empty = (controls: readonly HTMLElement[]): boolean =>
			controls.length > 0 && controls.every((control) => control.closest(`[${HIDDEN}]`) !== null);
		for (let i = 0; i < this.#stacks.length; i++) {
			const stack = this.#stacks[i]!;
			stack.node.toggleAttribute(HIDDEN, empty(stack.controls));
		}
		for (let i = 0; i < this.#groups.length; i++) {
			const group = this.#groups[i]!;
			group.node.toggleAttribute(HIDDEN, empty(group.controls));
		}
		for (let i = 0; i < this.#panels.length; i++) {
			const panel = this.#panels[i]!;
			setTabHidden(this.#root, panel.tabId, 'custom', empty(panel.controls));
		}
	}
}

export function applyRibbonVisibility(root: HTMLElement, isHidden: (id: string) => boolean): void {
	const cache = new RibbonVisibilityCache(root);
	cache.apply(isHidden);
}
