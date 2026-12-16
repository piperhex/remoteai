// System clipboard integration for the grid, through the core's copy/paste payloads. Copy writes
// text/plain (TSV) and text/html; paste prefers the internal payload (formats, formulas, cut),
// then text/html (a table), then text/plain. Keyboard copy/paste use the native clipboard events
// of the grid's focus sink, which need no permission; menu commands use the async Clipboard API.
import {
	CUT_MULTIPLE,
	parseHtmlTable,
	pasteAreas,
	type CellRange,
	type ClipboardPayload,
	type PasteRequest,
} from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import { customizationOf } from './customization';

export interface ClipboardHost {
	ctx: EditorContext;
	/** The focus sink textarea (native copy/cut/paste events fire on it). */
	sink: HTMLTextAreaElement;
	isEditing(): boolean;
	/** Shows (or clears) the marching-ants marquee. */
	setMarquee(range: CellRange | undefined, sheet: number): void;
	/** Selects the pasted range. */
	selectRange(range: CellRange): void;
}

/** The range the marching ants run around (the copied or cut cells), on a sheet. */
export interface CopyMarquee {
	range: CellRange;
	sheet: number;
}

export interface GridClipboard {
	/**
	 * Routes the native copy, cut and paste events of another focus target (the Page Layout view)
	 * through this same clipboard (`accept` skips events, such as those of an editor inside it);
	 * returns the detach function.
	 */
	attach(target: EventTarget, accept?: (event: ClipboardEvent) => boolean): () => void;
	/** The marquee now shown, and a subscription to its changes (returns the unsubscribe function). */
	marquee(): CopyMarquee | undefined;
	onMarquee(listener: (marquee: CopyMarquee | undefined) => void): () => void;
	copy(cut: boolean): ClipboardPayload | undefined;
	prepareNativeCopy(cut: boolean): void;
	writeSystem(cut: boolean): Promise<boolean>;
	pasteSystem(mode?: PasteRequest): Promise<boolean>;
	paste(data: { html?: string; text?: string }, mode?: PasteRequest): boolean;
	clearMarquee(): boolean;
	internal(): ClipboardPayload | undefined;
	destroy(): void;
}

const normalize = (text: string): string => text.replace(/\r\n/g, '\n').replace(/\n+$/, '');

export function createGridClipboard(host: ClipboardHost): GridClipboard {
	const { ctx, sink } = host;
	let internal: ClipboardPayload | undefined;
	let internalSheet = 0;
	let pendingNative: ClipboardPayload | undefined;
	let marquee = false;
	let shown: CopyMarquee | undefined;
	const listeners = new Set<(marquee: CopyMarquee | undefined) => void>();
	const setMarquee = (range: CellRange | undefined, sheet: number) => {
		shown = range ? { range, sheet } : undefined;
		host.setMarquee(range, sheet);
		for (const listener of listeners) listener(shown);
	};

	const lastRange = (): CellRange | undefined => {
		const ranges = ctx.selection.get().ranges;
		return ranges[ranges.length - 1];
	};

	const copy = (cut: boolean): ClipboardPayload | undefined => {
		const session = ctx.session();
		const range = lastRange();
		if (!session || !range) return undefined;
		const ranges = ctx.selection.get().ranges;
		const sheet = ctx.activeSheet();
		let payload: ClipboardPayload;
		try {
			// Several areas copy when they share rows or columns (Excel's rule); they cannot be cut.
			if (ranges.length > 1 && cut) throw new RangeError(CUT_MULTIPLE);
			payload =
				ranges.length > 1
					? session.copyAreas(sheet, ranges)
					: cut && !ctx.readOnly()
						? session.cut(sheet, range)
						: session.copy(sheet, range);
		} catch (error) {
			ctx.toast(ctx.t(error instanceof Error ? error.message : String(error)), 'warning');
			return undefined;
		}
		internal = payload;
		internalSheet = sheet;
		marquee = true;
		setMarquee(ranges.length > 1 ? (ranges[0] ?? range) : range, sheet);
		return payload;
	};

	const clearMarquee = (): boolean => {
		if (!marquee) return false;
		marquee = false;
		if (internal?.cut) internal = { ...internal, cut: false };
		setMarquee(undefined, internalSheet);
		return true;
	};

	const apply = (payload: ClipboardPayload | string, mode: PasteRequest): boolean => {
		const session = ctx.session();
		const at = lastRange();
		if (!session || !at || ctx.readOnly()) return false;
		const areas = ctx.selection.get().ranges;
		try {
			const wasCut = typeof payload !== 'string' && payload.cut;
			const range =
				areas.length > 1
					? pasteAreas(session, ctx.activeSheet(), areas, payload, mode)
					: session.paste(ctx.activeSheet(), at, payload, mode);
			host.selectRange(range);
			if (typeof payload !== 'string' && wasCut) {
				internal = { ...payload, cut: false };
				clearMarquee();
			}
			return true;
		} catch (error) {
			ctx.toast(ctx.t(error instanceof Error ? error.message : String(error)), 'warning');
			return false;
		}
	};

	const paste = (data: { html?: string; text?: string }, mode: PasteRequest = 'all'): boolean => {
		const text = data.text ?? '';
		if (internal && (text === '' || normalize(text) === normalize(internal.tsv)))
			return apply(internal, mode);
		const workbook = ctx.workbook();
		if (data.html && workbook) {
			const base = workbook.styles[0];
			const cells = base
				? parseHtmlTable(data.html, base, { date1904: workbook.date1904 })
				: undefined;
			if (cells && cells.rows > 0) return apply({ tsv: text, html: data.html, cells }, mode);
		}
		if (text) return apply(text, mode);
		return false;
	};

	const onCopy = (event: ClipboardEvent) => {
		// `capabilities.copy` off: nothing leaves the workbook, not even through the browser.
		if (customizationOf(ctx).commands.has(event.type === 'cut' ? 'edit.cut' : 'edit.copy')) {
			event.preventDefault();
			return;
		}
		if (host.isEditing()) return;
		const payload = pendingNative ?? copy(event.type === 'cut');
		pendingNative = undefined;
		sink.value = '';
		if (!payload || !event.clipboardData) return;
		event.preventDefault();
		event.clipboardData.setData('text/plain', payload.tsv);
		event.clipboardData.setData('text/html', payload.html);
	};
	const onPaste = (event: ClipboardEvent) => {
		if (host.isEditing()) return;
		event.preventDefault();
		const data = event.clipboardData;
		paste({ html: data?.getData('text/html') ?? '', text: data?.getData('text/plain') ?? '' });
	};
	const attached = new Set<() => void>();
	const attach = (
		target: EventTarget,
		accept: (event: ClipboardEvent) => boolean = () => true,
	): (() => void) => {
		const copyListener = ((event: ClipboardEvent) =>
			accept(event) && onCopy(event)) as EventListener;
		const pasteListener = ((event: ClipboardEvent) =>
			accept(event) && onPaste(event)) as EventListener;
		target.addEventListener('copy', copyListener);
		target.addEventListener('cut', copyListener);
		target.addEventListener('paste', pasteListener);
		const detach = () => {
			attached.delete(detach);
			target.removeEventListener('copy', copyListener);
			target.removeEventListener('cut', copyListener);
			target.removeEventListener('paste', pasteListener);
		};
		attached.add(detach);
		return detach;
	};
	const detachSink = attach(sink);

	return {
		attach,
		marquee: () => shown,
		onMarquee(listener) {
			listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		copy,
		clearMarquee,
		paste,
		internal: () => internal,
		prepareNativeCopy(cut) {
			pendingNative = copy(cut);
			if (!pendingNative) return;
			// A non-empty selection in the focused textarea makes every browser fire copy / cut.
			sink.value = pendingNative.tsv || ' ';
			sink.select();
		},
		async writeSystem(cut) {
			const payload = copy(cut);
			if (!payload) return false;
			const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
			try {
				if (clipboard?.write && typeof ClipboardItem !== 'undefined') {
					await clipboard.write([
						new ClipboardItem({
							'text/plain': new Blob([payload.tsv], { type: 'text/plain' }),
							'text/html': new Blob([payload.html], { type: 'text/html' }),
						}),
					]);
					return true;
				}
				if (clipboard?.writeText) {
					await clipboard.writeText(payload.tsv);
					return true;
				}
			} catch {
				// Fall through to the internal clipboard only.
			}
			return false;
		},
		async pasteSystem(mode = 'all') {
			const clipboard = typeof navigator === 'undefined' ? undefined : navigator.clipboard;
			try {
				if (clipboard?.read) {
					const items = await clipboard.read();
					let html = '';
					let text = '';
					for (const item of items) {
						if (!html && item.types.includes('text/html'))
							html = await (await item.getType('text/html')).text();
						if (!text && item.types.includes('text/plain'))
							text = await (await item.getType('text/plain')).text();
					}
					return paste({ html, text }, mode);
				}
				if (clipboard?.readText) return paste({ text: await clipboard.readText() }, mode);
			} catch {
				if (internal) return apply(internal, mode);
				ctx.toast(
					ctx.t("The browser didn't allow access to the clipboard. Use Ctrl+V to paste."),
					'warning',
				);
				return false;
			}
			if (internal) return apply(internal, mode);
			return false;
		},
		destroy() {
			detachSink();
			for (const detach of [...attached]) detach();
			listeners.clear();
		},
	};
}
