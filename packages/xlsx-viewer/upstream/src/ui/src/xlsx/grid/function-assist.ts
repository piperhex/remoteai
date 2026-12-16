// Function autocomplete list and argument tooltip, shared by the in-cell editor and the formula
// bar. Pure text logic lives in ooxml-core (xlsx/formula/editor-text); this module owns the popup DOM and its keys.
import { FUNCTION_CATALOG, type FunctionInfo } from 'ooxml-core/xlsx';
import { ensureStyle, h } from './dom';
import { centreInList, hideFromTopLayer, showInTopLayer } from '../../ribbon/top-layer';
import type { FormulaField } from './formula-field';
import {
	activeParam,
	callAtCaret,
	functionMatches,
	nameAtCaret,
	splice,
	syntaxParams,
} from 'ooxml-core/xlsx';

/** The edited box in viewport coordinates: the popup opens under it, or above when it must. */
export interface AssistAnchor {
	left: number;
	top: number;
	bottom: number;
}

export interface FunctionAssist {
	update(field: FormulaField, anchor: AssistAnchor): void;
	/** True when the key was consumed by the popup. */
	handleKey(event: KeyboardEvent, field: FormulaField): boolean;
	close(): void;
	isOpen(): boolean;
	destroy(): void;
}

type Translate = (key: string, vars?: Record<string, string | number>) => string;

const CSS = `
.xg-assist{position:fixed;inset:auto;margin:0;padding:0;border:0;background:none;overflow:visible;z-index:60;font:var(--office-font-size-sm,12px)/var(--office-line-height,1.4) var(--xve-font, var(--office-font, system-ui, sans-serif));color:var(--xve-foreground, var(--office-foreground, #252423))}
.xg-assist[hidden]{display:none}
.xg-assist-list{position:relative;background:var(--xve-popover, var(--office-popover, #fff));border:1px solid var(--xve-border, var(--office-border, #c8c6c4));box-shadow:0 4px 12px rgba(0,0,0,.16);min-width:180px;max-height:240px;overflow:auto;margin:0;padding:2px 0;list-style:none}
.xg-assist-option{padding:2px 8px;cursor:default;white-space:nowrap}
.xg-assist-option[aria-selected="true"]{background:var(--xve-accent, var(--office-selected, #e1dfdd))}
.xg-assist-desc{background:var(--xve-popover, var(--office-popover, #fff));border:1px solid var(--xve-border, var(--office-border, #c8c6c4));border-top:0;padding:4px 8px;max-width:320px;white-space:normal;color:var(--xve-muted-foreground, var(--office-muted-foreground, #605e5c))}
.xg-assist-tip{background:var(--xve-popover, var(--office-popover, #fff));border:1px solid var(--xve-border, var(--office-border, #c8c6c4));box-shadow:0 2px 6px rgba(0,0,0,.12);padding:2px 6px;white-space:nowrap}
.xg-assist-name{color:var(--xve-primary, var(--office-accent, #0f6cbd));text-decoration:underline}
.xg-assist-param-active{font-weight:700}
@media (forced-colors:active){.xg-assist-option[aria-selected="true"]{forced-color-adjust:none;background:Highlight;color:HighlightText}}
`;

/** Scrolls the list only (never the grid behind it) so `option` is in view. */
function revealInList(list: HTMLElement, option: HTMLElement): void {
	const top = option.offsetTop;
	const bottom = top + option.offsetHeight;
	if (top < list.scrollTop || bottom > list.scrollTop + list.clientHeight)
		centreInList(list, option);
}

const styleRoot = (container: HTMLElement): ShadowRoot | HTMLElement => {
	const root = container.getRootNode();
	return typeof ShadowRoot !== 'undefined' && root instanceof ShadowRoot ? root : container;
};

export function createFunctionAssist(
	doc: Document,
	container: HTMLElement,
	t: Translate,
	catalog: readonly FunctionInfo[] = FUNCTION_CATALOG,
): FunctionAssist {
	ensureStyle(styleRoot(container), 'xg-assist', CSS);
	const root = h(doc, 'div', 'xg-assist');
	root.hidden = true;
	const list = h(doc, 'ul', 'xg-assist-list', { role: 'listbox', 'aria-label': t('Functions') });
	const desc = h(doc, 'div', 'xg-assist-desc');
	const tip = h(doc, 'div', 'xg-assist-tip', { role: 'tooltip' });
	container.append(root);

	let matches: FunctionInfo[] = [];
	let selected = 0;
	let token: { start: number; prefix: string } | undefined;
	let lastField: FormulaField | undefined;

	let anchor: AssistAnchor = { left: 0, top: 0, bottom: 0 };

	const close = () => {
		matches = [];
		token = undefined;
		hideFromTopLayer(root);
		root.hidden = true;
		root.replaceChildren();
	};

	// Viewport coordinates in the top layer, so the grid's clipping and the sheet tabs never cut the
	// popup: kept inside the window, and flipped above the edited box when there is no room below.
	const place = () => {
		root.hidden = false;
		showInTopLayer(root);
		const view = doc.defaultView;
		const width = view?.innerWidth ?? 1024;
		const height = view?.innerHeight ?? 768;
		const w = root.offsetWidth;
		const h = root.offsetHeight;
		root.style.left = `${Math.max(4, Math.min(anchor.left, width - w - 4))}px`;
		const below = anchor.bottom + 2;
		const flip = h > 0 && below + h > height - 4 && anchor.top - 2 - h >= 4;
		root.style.top = `${flip ? anchor.top - 2 - h : below}px`;
	};

	const renderList = () => {
		list.replaceChildren();
		matches.forEach((info, index) => {
			const option = h(doc, 'li', 'xg-assist-option', {
				role: 'option',
				'aria-selected': String(index === selected),
			});
			option.dataset.name = info.name;
			option.textContent = info.name;
			option.addEventListener('mousedown', (event) => {
				event.preventDefault();
				selected = index;
				if (lastField) accept(lastField);
			});
			list.append(option);
		});
		desc.textContent = matches[selected]?.description ?? '';
		root.replaceChildren(list, desc);
		place();
		const option = list.children[selected] as HTMLElement | undefined;
		if (option) revealInList(list, option);
	};

	const renderTip = (info: FunctionInfo, argIndex: number) => {
		const { name, params } = syntaxParams(info.syntax);
		const active = activeParam(params, argIndex);
		tip.replaceChildren();
		const nameSpan = h(doc, 'span', 'xg-assist-name');
		nameSpan.textContent = name || info.name;
		tip.append(nameSpan, doc.createTextNode('('));
		params.forEach((param, index) => {
			if (index > 0) tip.append(doc.createTextNode(', '));
			const span = h(
				doc,
				'span',
				index === active ? 'xg-assist-param xg-assist-param-active' : 'xg-assist-param',
			);
			span.textContent = param;
			tip.append(span);
		});
		tip.append(doc.createTextNode(')'));
		root.replaceChildren(tip);
		place();
	};

	const accept = (field: FormulaField) => {
		const info = matches[selected];
		if (!info || !token) return;
		const next = splice(
			field.input.value,
			token.start,
			field.input.selectionEnd ?? field.input.value.length,
			`${info.name}(`,
		);
		close();
		field.setText(next.text, next.caret);
		field.input.dispatchEvent(new Event('input', { bubbles: true }));
	};

	return {
		update(field, at) {
			lastField = field;
			anchor = at;
			const text = field.input.value;
			const caret = field.input.selectionEnd ?? text.length;
			token = nameAtCaret(text, caret);
			const found = token ? functionMatches(token.prefix, 12, catalog) : [];
			if (found.length) {
				const previous = matches[selected]?.name;
				matches = found;
				const keep = previous ? found.findIndex((m) => m.name === previous) : -1;
				selected = keep >= 0 ? keep : 0;
				renderList();
				return;
			}
			matches = [];
			const call = callAtCaret(text, caret);
			const info = call ? catalog.find((entry) => entry.name === call.name) : undefined;
			if (call && info) {
				renderTip(info, call.argIndex);
				return;
			}
			close();
		},
		handleKey(event, field) {
			if (root.hidden) return false;
			if (!matches.length) {
				if (event.key === 'Escape') {
					close();
					return true;
				}
				return false;
			}
			if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
				const step = event.key === 'ArrowDown' ? 1 : -1;
				selected = (selected + step + matches.length) % matches.length;
				renderList();
			} else if (event.key === 'Tab' || (event.key === 'Enter' && !event.altKey)) {
				accept(field);
			} else if (event.key === 'Escape') {
				close();
			} else return false;
			event.preventDefault();
			event.stopPropagation();
			return true;
		},
		close,
		isOpen: () => !root.hidden,
		destroy() {
			close();
			root.remove();
		},
	};
}
