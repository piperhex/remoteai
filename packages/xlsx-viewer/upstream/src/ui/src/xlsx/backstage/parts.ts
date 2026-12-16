/** Shared building blocks and the host interface of the File backstage pages. */
import type { FileRecovery } from '../../files/file-recovery';
import type { WorkbookProperties } from 'ooxml-core/xlsx';
import type { EditorContext } from 'ooxml-core/xlsx/ui';
import type { CloudFileProvider, CloudOpenedFile } from 'ooxml-core/embedding';
import type { FileCommand } from '../events';
import { ribbonIcon } from '../ribbon/icons';
import type { SaveState } from '../title-bar';
import type { TemplateId } from 'ooxml-core/xlsx/ui';
import type { ShareHost } from './pages-share';
import type { ExcelRegionContext } from 'ooxml-core/xlsx/ui';
import type { ResolvedExcelCustomization } from '../customization';
import type { QuickAccessPreferences } from '../../chrome/quick-access';

export type CalculationMode = 'automatic' | 'manual';
/** Iterative calculation: maximum iterations and maximum change; undefined when off. */
export type IterationSettings = { count: number; delta: number } | undefined;
export interface EditorOptions {
	locale: string;
	theme: string;
	author: string;
	calculation: CalculationMode;
	iteration: IterationSettings;
	r1c1?: boolean;
	/** Trust Center: download missing fonts (the host's locked value, or the reader's choice). */
	allowFontDownloads?: boolean;
	/** The host set `googleFonts`, so the font download toggle is read-only. */
	fontDownloadsLocked?: boolean;
}

/** What the File view needs from the editor; every value is read when a page opens. */
export interface BackstageHost {
	recovery?: FileRecovery;
	quickAccess?: QuickAccessPreferences;
	refreshQuickAccess?(): void;
	readonly ctx: EditorContext;
	fileName(): string;
	saveState(): SaveState;
	fileCommand(command: FileCommand, fileName?: string): void;
	newFromTemplate(id: TemplateId): void;
	/** Cloud places File > Open offers besides this device. */
	fileProviders?(): readonly CloudFileProvider[];
	/** Opens a file the user picked in a cloud place (the host closes the backstage). */
	openCloudFile?(file: CloudOpenedFile): void;
	close(): void;
	options(): EditorOptions;
	setOption<K extends keyof EditorOptions>(key: K, value: EditorOptions[K]): void;
	/** Sets a workbook property (title, author, ...); an empty value clears it. */
	setProperty<K extends keyof WorkbookProperties>(key: K, value: WorkbookProperties[K]): void;
	passwordProtected?(): boolean;
	setPassword?(): Promise<void>;
	removePassword?(): void;
	hiddenActions(): readonly string[];
	setHiddenActions(ids: string[]): void;
	/** File > Share; without it the page only shows its title. */
	share?: ShareHost;
	/** The host customisation: removed pages and host pages (`backstage.extraPages`). */
	customization?(): ResolvedExcelCustomization;
	/** The context of a host File tab page. */
	regionContext?(region: string): ExcelRegionContext;
}

export interface PageContext {
	host: BackstageHost;
	content: HTMLElement;
	t: EditorContext['t'];
	doc: Document;
}

export function heading(page: PageContext, text: string, level: 'h2' | 'h3' = 'h2'): HTMLElement {
	const node = page.doc.createElement(level);
	node.textContent = text;
	return node;
}

export function paragraph(page: PageContext, text: string, className = ''): HTMLElement {
	const node = page.doc.createElement('p');
	node.textContent = text;
	if (className) node.className = className;
	return node;
}

export function primary(page: PageContext, label: string, run: () => void): HTMLButtonElement {
	const button = page.doc.createElement('button');
	button.type = 'button';
	button.className = 'xve-backstage-primary';
	button.textContent = label;
	button.addEventListener('click', run);
	return button;
}

export function labelled(page: PageContext, label: string, control: HTMLElement): HTMLElement {
	const wrap = page.doc.createElement('label');
	wrap.className = 'xve-backstage-field';
	const text = page.doc.createElement('span');
	text.textContent = label;
	control.setAttribute('aria-label', label);
	wrap.append(text, control);
	return wrap;
}

/** An action card: a title, a description and one button. */
export function card(
	page: PageContext,
	title: string,
	description: string,
	action: HTMLElement,
): HTMLElement {
	const node = page.doc.createElement('div');
	node.className = 'xve-backstage-card';
	const text = page.doc.createElement('div');
	text.append(heading(page, title, 'h3'), paragraph(page, description, 'xve-backstage-muted'));
	node.append(text, action);
	return node;
}

export function facts(page: PageContext, rows: Array<[string, string]>): HTMLElement {
	const list = page.doc.createElement('dl');
	list.className = 'xve-backstage-facts';
	for (const [label, value] of rows) {
		const term = page.doc.createElement('dt');
		term.textContent = page.t(label);
		const detail = page.doc.createElement('dd');
		detail.textContent = value;
		list.append(term, detail);
	}
	return list;
}

export function noteList(page: PageContext, notes: string[], empty: string): HTMLElement {
	const list = page.doc.createElement('ul');
	list.className = 'xve-compatibility-notes';
	for (const note of notes) {
		const item = page.doc.createElement('li');
		const text = page.doc.createElement('span');
		text.textContent = note;
		item.append(ribbonIcon(page.doc, 'warning', 16), text);
		item.querySelector('svg')?.classList.add('xve-icon');
		list.append(item);
	}
	if (!notes.length) {
		const item = page.doc.createElement('li');
		item.textContent = empty;
		list.append(item);
	}
	return list;
}

/** Runs a file command after closing the backstage, as Excel does. */
export const runFile = (page: PageContext, command: FileCommand, fileName?: string) => () => {
	page.host.close();
	page.host.fileCommand(command, fileName);
};
