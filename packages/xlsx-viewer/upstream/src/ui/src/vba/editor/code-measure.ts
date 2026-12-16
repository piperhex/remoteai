/**
 * The code pane's column width, kept current. It is measured from a run of digits in the pane's
 * font; a pane created hidden measures 0, so it measures again at each update until it has a
 * width, whenever its size changes (it was shown, a splitter moved) and once the fonts have
 * loaded. A change redraws the pane, as does a resize (more or fewer lines fit).
 *
 * @module vba/editor/code-measure
 */
import type { ReactiveController, ReactiveControllerHost } from 'lit';
import { visibleColumns, type ColumnWindow } from './code-lines';

/** Digits in the measuring run (`code-view`). */
const RUN = 64;

export interface CodeMeasureHost extends ReactiveControllerHost {
	readonly renderRoot: HTMLElement | DocumentFragment;
	readonly ownerDocument: Document;
}

export class CodeMeasure implements ReactiveController {
	/** Pixel width of one column, or 0 before the pane has been laid out. */
	charWidth = 0;
	private observer: ResizeObserver | undefined;
	private observed: Element | null = null;
	private connected = false;

	constructor(private readonly host: CodeMeasureHost) {
		host.addController(this);
	}

	/** The columns to draw of a long line for the textarea's scroll position and width. */
	columns(area: HTMLTextAreaElement | null): ColumnWindow {
		return visibleColumns(area?.scrollLeft ?? 0, area?.clientWidth ?? 0, this.charWidth);
	}

	hostConnected(): void {
		this.connected = true;
		const fonts = this.host.ownerDocument.fonts as FontFaceSet | undefined;
		void fonts?.ready.then(() => {
			if (this.connected) this.refresh();
		});
	}

	hostDisconnected(): void {
		this.connected = false;
		this.observer?.disconnect();
		this.observer = undefined;
		this.observed = null;
	}

	hostUpdated(): void {
		this.observe();
		if (!this.charWidth && this.measure()) this.host.requestUpdate();
	}

	/** Measure again and redraw (a resize can change the lines that fit even at the same width). */
	private refresh(): void {
		this.measure();
		this.host.requestUpdate();
	}

	/** Measure the column width; true when it changed. */
	private measure(): boolean {
		const run = this.host.renderRoot.querySelector<HTMLElement>('.measure');
		const width = (run?.getBoundingClientRect().width ?? 0) / RUN;
		if (!(width > 0) || width === this.charWidth) return false;
		this.charWidth = width;
		return true;
	}

	private observe(): void {
		const view = this.host.renderRoot.querySelector('.view');
		if (!view || view === this.observed) return;
		this.observer ??= this.makeObserver();
		if (this.observed) this.observer?.unobserve(this.observed);
		this.observed = view;
		this.observer?.observe(view);
	}

	private makeObserver(): ResizeObserver | undefined {
		const Observer = this.host.ownerDocument.defaultView?.ResizeObserver;
		return Observer
			? new Observer(() => {
					if (this.connected) this.refresh();
				})
			: undefined;
	}
}
