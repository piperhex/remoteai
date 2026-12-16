/**
 * Excel's File view. The shared `office-ui-backstage` draws the navigation column (Back, Info, New,
 * Open, Save and its siblings, Options with Customize Ribbon) and shows one page at a time; each
 * page is a light-DOM child that this module renders with its own content.
 */
import { defineBackstage } from '../../controls';
import type { OfficeBackstageItem } from '../../controls';
import type { BackstageHost, PageContext } from './parts';
import { renderInfo } from './pages-info';
import { renderExport, renderNew, renderPrint, renderSaveAs } from './pages-file';
import { renderOpen } from './pages-open';
import { renderAccount } from './pages-account';
import type { ExcelOptions } from './options-dialog';
import { renderShare } from './pages-share';
import { createHostBackstagePages } from '../../embedding/host-backstage';
import type { ExcelRegionContext } from 'ooxml-core/xlsx/ui';
import { EMPTY_EXCEL_CUSTOMIZATION } from '../customization';

export type { BackstageHost, EditorOptions, CalculationMode, IterationSettings } from './parts';
export { participants, type ShareHost } from './pages-share';
export { compatibilityNotes, contentNotes, formatNotes } from './pages-info';
export { createTemplateWorkbook, TEMPLATES, type TemplateId } from 'ooxml-core/xlsx/ui';

/** The File view's pages; `options` and `customize` open the Options dialog instead. */
export type BackstagePage =
	| 'info'
	| 'new'
	| 'open'
	| 'saveAs'
	| 'print'
	| 'share'
	| 'export'
	| 'account'
	| 'options'
	| 'customize';
type ContentPage = Exclude<BackstagePage, 'options' | 'customize'>;

export interface Backstage {
	readonly element: HTMLElement;
	open(page?: BackstagePage): void | Promise<void>;
	close(): void;
	readonly isOpen: boolean;
	/** Re-renders the open page (after a locale change). */
	relocalize(): void;
	/** Re-renders `page` when it is the one open (its state changed). */
	refresh(page: BackstagePage): void;
	/** Re-applies the host customisation: removed pages, host pages and their contexts. */
	applyCustomization(): void;
	/** Tears the host pages down. */
	destroy(): void;
}

type BackstageElement = HTMLElement & {
	items: readonly OfficeBackstageItem[];
	open: boolean;
	show(page?: string): void;
	close(): void;
};

/** Pages in navigation order; Save has no page of its own and Options sit in the footer group. */
const PAGES: Array<[ContentPage, string]> = [
	['info', 'Info'],
	['new', 'New'],
	['open', 'Open'],
	['saveAs', 'Save As'],
	['print', 'Print'],
	['share', 'Share'],
	['export', 'Export'],
	['account', 'Account'],
];
const RENDERERS: Record<ContentPage, (page: PageContext) => void> = {
	info: renderInfo,
	new: renderNew,
	open: renderOpen,
	saveAs: renderSaveAs,
	print: renderPrint,
	share: renderShare,
	export: renderExport,
	account: renderAccount,
};

export function createBackstage(host: BackstageHost): Backstage {
	const { ctx } = host;
	const doc = ctx.host.ownerDocument;
	defineBackstage();
	const element = doc.createElement('office-ui-backstage') as BackstageElement;
	element.className = 'xve-backstage';
	element.setAttribute('part', 'backstage');
	const contents = new Map<ContentPage, HTMLElement>();
	for (const [page] of PAGES) {
		const content = doc.createElement('div');
		content.className = 'xve-backstage-content';
		content.dataset.backstagePage = page;
		content.hidden = true;
		contents.set(page, content);
		element.append(content);
	}
	const custom = () => host.customization?.() ?? EMPTY_EXCEL_CUSTOMIZATION;
	const hasAccount = () => !!host.fileProviders?.().length || !!custom().account;
	const hostPages = createHostBackstagePages<ExcelRegionContext>(element, {
		context: (region) => host.regionContext!(region),
		pageClass: 'xve-backstage-content',
		label: '[xlsx-editor]',
	});
	let current: ContentPage = 'info';
	let options: ExcelOptions | undefined;
	let optionsRequest = 0;
	const show = (page: ContentPage) => {
		current = page;
		RENDERERS[page]({ host, content: contents.get(page)!, t: ctx.t, doc });
	};
	/** Options and Customize Ribbon are one dialog: the backstage steps aside for it. */
	const showOptions = async (category?: string): Promise<void> => {
		const request = ++optionsRequest;
		if (!options) {
			try {
				const { createExcelOptions } = await import('./options-dialog');
				const customization = custom();
				if (
					request !== optionsRequest ||
					!element.isConnected ||
					customization.fileHidden ||
					customization.backstagePages.has('options')
				)
					return;
				options = createExcelOptions(host);
				element.after(options.element);
			} catch (error) {
				if (request === optionsRequest && element.isConnected)
					ctx.toast(ctx.t(error instanceof Error ? error.message : String(error)), 'error');
				return;
			}
		}
		if (element.open) element.close();
		host.close();
		options.show(category);
	};
	element.addEventListener('office-backstage-select', (event) => {
		const id = (event as CustomEvent<{ id: string }>).detail.id;
		optionsRequest++;
		if (hostPages.show(id)) return;
		if (id === 'save') {
			host.close();
			host.fileCommand('save');
		} else if (id === 'close') {
			host.close();
			host.fileCommand('close');
		} else if (id === 'options') void showOptions();
		else if (contents.has(id as ContentPage)) show(id as ContentPage);
	});
	// Back and Escape close the element itself; the host restores focus and tracks the state.
	element.addEventListener('office-backstage-close', (event) => {
		if ((event as CustomEvent<{ reason: string }>).detail.reason !== 'api') host.close();
	});
	const relocalize = () => {
		element.setAttribute('label', ctx.t('File'));
		element.setAttribute('back-label', ctx.t('Back to workbook'));
		const item = (id: string, label: string, group?: 'footer'): OfficeBackstageItem => ({
			id,
			label: ctx.t(label),
			...(group ? { group } : {}),
		});
		const label = new Map(PAGES);
		const page = (id: ContentPage) => item(id, label.get(id)!);
		hostPages.setPages(custom().extraPages);
		const hidden = custom().backstagePages;
		// Account shows the host's profile and `fileProviders`: without either there is nothing to show.
		const noAccount = !hasAccount();
		element.items = hostPages.items(
			[
				page('info'),
				page('new'),
				page('open'),
				item('save', 'Save'),
				page('saveAs'),
				page('print'),
				page('share'),
				page('export'),
				item('close', 'Close'),
				page('account'),
				item('options', 'Options', 'footer'),
			].filter((entry) => !hidden.has(entry.id) && !(noAccount && entry.id === 'account')),
		);
		options?.relocalize();
		if (element.open) show(current);
	};
	relocalize();
	return {
		element,
		open(requested = 'info') {
			// A host that hid the File tab (`ribbon.hiddenTabs`) removed the backstage with it.
			if (custom().fileHidden) return;
			const hidden = custom().backstagePages;
			const page =
				hidden.has(requested === 'customize' ? 'options' : requested) ||
				(requested === 'account' && !hasAccount())
					? 'info'
					: requested;
			if (page === 'options' || page === 'customize')
				return showOptions(page === 'customize' ? 'ribbon' : undefined);
			optionsRequest++;
			show(page);
			element.show(page);
		},
		close() {
			optionsRequest++;
			element.close();
		},
		get isOpen() {
			return element.open;
		},
		relocalize,
		refresh(page) {
			if (element.open && current === page) show(page);
		},
		applyCustomization() {
			// Hiding File while its backstage is open closes it; the host returns focus to the ribbon.
			if (custom().fileHidden && element.open) {
				element.close();
				host.close();
			}
			relocalize();
			hostPages.refresh();
		},
		destroy() {
			optionsRequest++;
			hostPages.destroy();
		},
	};
}
