/**
 * The VBA elements' own small pictures, drawn here (simple geometric shapes on a 20-unit grid,
 * coloured by the stylesheets through `currentColor` and classes) so the shared icon set does not
 * grow for one subpath. Every picture is decorative (`aria-hidden`): the control around it is named.
 *
 * @module vba/icons
 */
import { html, svg, type TemplateResult } from 'lit';
import type { VbaMsgBoxIcon } from './msgbox-style';
import type { VbaModuleKind } from './types';

export type VbaGlyph =
	| 'run'
	| 'stepInto'
	| 'stepOver'
	| 'stepOut'
	| 'pause'
	| 'breakpoint'
	| 'clearBreakpoints'
	| 'reset'
	| 'module'
	| 'class'
	| 'document'
	| 'form'
	| 'folder'
	| 'project'
	| 'find'
	| 'undo'
	| 'redo'
	| 'remove'
	| 'explorer'
	| 'close'
	| 'collapse'
	| 'expand';

// prettier-ignore
const SHAPES: Readonly<Record<VbaGlyph, TemplateResult>> = {
	stepInto: svg`<path d="M10 2v9 M6 7l4 4 4-4"></path><circle class="fill" cx="10" cy="16" r="2"></circle>`,
	stepOver: svg`<path d="M2 10a8 8 0 0116 0 M14 7l4 4V6"></path><circle class="fill" cx="10" cy="15" r="2"></circle>`,
	stepOut: svg`<path d="M10 12V3 M6 7l4-4 4 4"></path><circle class="fill" cx="10" cy="16" r="2"></circle>`,
	pause: svg`<path class="fill" d="M5 4h3v12H5z M12 4h3v12h-3z"></path>`,
	breakpoint: svg`<circle class="fill" cx="10" cy="10" r="6"></circle>`,
	clearBreakpoints: svg`<circle cx="8" cy="8" r="5"></circle><path d="M12 12l6 6 M12 18l6-6"></path>`,
	run: svg`<path class="fill" d="M6 4l10 6-10 6z"></path>`,
	reset: svg`<rect class="fill" x="5" y="5" width="10" height="10" rx="1"></rect>`,
	module: svg`<path d="M5 3h7l3 3v11H5z M12 3v3h3 M7.5 9.5h5 M7.5 12h5 M7.5 14.5h3"></path>`,
	class: svg`<path d="M5 3h7l3 3v11H5z M12 3v3h3"></path><circle cx="10" cy="12" r="2.5"></circle>`,
	document: svg`<path d="M3 4h14v12H3z M3 8h14 M8 8v8"></path>`,
	form: svg`<path d="M3 4h14v12H3z M3 7h14 M6 10h8v2H6z"></path>`,
	folder: svg`<path d="M2.5 5.5h5l1.5 1.5h8.5v8.5h-15z"></path>`,
	project: svg`<path d="M3 3h6v6H3z M11 11h6v6h-6z M6 9v5h5"></path>`,
	find: svg`<circle cx="8.5" cy="8.5" r="4.5"></circle><path d="M12 12l5 5"></path>`,
	undo: svg`<path d="M7 5L3 9l4 4 M3 9h9a4 4 0 010 8H9"></path>`,
	redo: svg`<path d="M13 5l4 4-4 4 M17 9H8a4 4 0 000 8h3"></path>`,
	remove: svg`<path d="M4 6h12 M8 6V4h4v2 M6 6l1 11h6l1-11"></path>`,
	explorer: svg`<path d="M3 4h4v4H3z M9 6h8 M5 8v8h4 M9 12h8 M9 16h8"></path>`,
	close: svg`<path d="M5 5l10 10 M15 5L5 15"></path>`,
	collapse: svg`<path d="M5 8l5 5 5-5"></path>`,
	expand: svg`<path d="M5 12l5-5 5 5"></path>`,
};

/** A decorative 20-unit picture; `className` lets a stylesheet size and colour it. */
export function vbaGlyph(name: VbaGlyph, className = 'glyph'): TemplateResult {
	// prettier-ignore
	return html`<svg class=${className} viewBox="0 0 20 20" aria-hidden="true">${SHAPES[name]}</svg>`;
}

/** The glyph a module of `kind` shows in the Project Explorer. */
export function moduleGlyph(kind: VbaModuleKind): TemplateResult {
	return vbaGlyph(kind === 'standard' ? 'module' : kind, `glyph kind-${kind}`);
}

// prettier-ignore
const MSGBOX: Readonly<Record<VbaMsgBoxIcon, TemplateResult>> = {
	critical: svg`<circle class="disc" cx="16" cy="16" r="14"></circle><path class="mark" d="M11 11l10 10 M21 11L11 21"></path>`,
	question: svg`<circle class="disc" cx="16" cy="16" r="14"></circle><path class="mark" d="M12 12.5a4 4 0 117 2.6c-1.6 1.4-3 2-3 4.4"></path><circle class="dot" cx="16" cy="23.5" r="1.6"></circle>`,
	exclamation: svg`<path class="disc" d="M16 3l14 25H2z"></path><path class="mark" d="M16 11v9"></path><circle class="dot" cx="16" cy="24" r="1.6"></circle>`,
	information: svg`<circle class="disc" cx="16" cy="16" r="14"></circle><circle class="dot" cx="16" cy="9.5" r="1.8"></circle><path class="mark" d="M16 14v10"></path>`,
};

/** The MsgBox icon, named for assistive technology by `label`. */
export function msgBoxIcon(icon: VbaMsgBoxIcon, label: string): TemplateResult {
	// prettier-ignore
	return html`<svg class="msgbox-icon icon-${icon}" viewBox="0 0 32 32" role="img" aria-label=${label}>${MSGBOX[icon]}</svg>`;
}
