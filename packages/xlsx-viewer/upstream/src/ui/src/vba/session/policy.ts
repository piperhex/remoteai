/**
 * The rules a macro session decides by, as pure functions over the project model: what the trust
 * bar says, which procedures run when content is enabled, and which application class each
 * document module stands for. No DOM, no runtime. Everything here works on locked projects too
 * (their source is not shown, but Office still runs their open events once content is enabled).
 */
import {
	splitVbaModuleSource,
	type VbaHostProduct,
	type VbaProjectModel,
	type VbaProjectRead,
	type VbaRunnableModule,
} from 'ooxml-core/vba';
import type { VbaTranslate } from '../strings/index';
import type { VbaTrustModel } from '../types';

/** One thing a session runs when the user enables content. */
export type VbaOpenAction =
	| {
			readonly kind: 'event';
			readonly module: string;
			readonly event: string;
			readonly label: string;
	  }
	| { readonly kind: 'macro'; readonly name: string; readonly label: string };

/** `VB_Base` of the Excel document modules (the application's coclass ids, as files store them). */
const EXCEL_BASES: Readonly<Record<string, string>> = {
	'0{00020819-0000-0000-c000-000000000046}': 'Workbook',
	'0{00020820-0000-0000-c000-000000000046}': 'Worksheet',
	'0{00020821-0000-0000-c000-000000000046}': 'Chart',
};

/**
 * The application class a document module extends (`Workbook` for `ThisWorkbook`), which is what
 * its event handlers are named after (`Workbook_Open`). Undefined for a module the product has no
 * class for (PowerPoint has no document modules).
 */
export function documentClassOf(
	product: VbaHostProduct,
	module: VbaRunnableModule,
): string | undefined {
	if (module.kind !== 'document') return undefined;
	if (product === 'excel') {
		const base = splitVbaModuleSource(module.source).attributes.find(
			(item) => item.name.toLowerCase() === 'vb_base',
		);
		const known = base && EXCEL_BASES[base.value.toLowerCase()];
		if (known) return known;
		return module.name.toLowerCase() === 'thisworkbook' ? 'Workbook' : 'Worksheet';
	}
	if (product === 'word' || product === 'visio') return 'Document';
	return undefined;
}

/** The document event each product raises as a file opens, by the class that raises it. */
const OPEN_EVENTS: Readonly<Record<VbaHostProduct, { cls: string; event: string } | undefined>> = {
	excel: { cls: 'Workbook', event: 'Open' },
	word: { cls: 'Document', event: 'Open' },
	visio: { cls: 'Document', event: 'DocumentOpened' },
	powerpoint: undefined,
};

/** The auto macros each product runs as a document opens (PowerPoint runs them only in add-ins). */
const OPEN_MACROS: Readonly<Record<VbaHostProduct, readonly string[]>> = {
	excel: ['auto_open'],
	word: ['autoopen'],
	visio: [],
	powerpoint: [],
};

/**
 * What runs when the user enables content, in the order Office runs it: the document's open
 * event (`Workbook_Open`, `Document_Open`, Visio's `Document_DocumentOpened`), then the open auto
 * macros of standard modules (`Auto_Open`; Word's `AutoOpen`, or `Main` in a module named
 * `AutoOpen`). PowerPoint runs nothing as a presentation opens.
 */
export function openActions(product: VbaHostProduct, project: VbaProjectModel): VbaOpenAction[] {
	const open = OPEN_EVENTS[product];
	const modules = new Map(project.runnableModules().map((module) => [module.name, module]));
	const events: VbaOpenAction[] = [];
	const macros: VbaOpenAction[] = [];
	for (const { module, procedure } of project.autoExecProcedures()) {
		const auto = procedure.autoExec;
		const owner = modules.get(module);
		if (!auto || !owner) continue;
		const label = `${module}.${procedure.name}`;
		if (auto.kind === 'document-event' && open) {
			if (
				documentClassOf(product, owner) === open.cls &&
				auto.object.toLowerCase() === open.cls.toLowerCase() &&
				auto.event.toLowerCase() === open.event.toLowerCase()
			)
				events.push({ kind: 'event', module, event: open.event, label });
		} else if (auto.kind === 'auto-macro' && owner.kind === 'standard') {
			const event = auto.event.toLowerCase();
			const isOpen =
				OPEN_MACROS[product].includes(event) ||
				(product === 'word' && event === 'main' && auto.object.toLowerCase() === 'autoopen');
			if (isOpen) macros.push({ kind: 'macro', name: label, label });
		}
	}
	return [...events, ...macros];
}

/** The trust bar for a project as read (none for a file without one). */
export function trustModelOf(
	read: VbaProjectRead,
	product: VbaHostProduct,
	t: VbaTranslate,
): VbaTrustModel | null {
	switch (read.status) {
		case 'none':
			return null;
		case 'untrusted':
			return { kind: 'suspicious', message: t('projectUntrusted') };
		case 'unreadable':
			return { kind: 'suspicious', message: t('projectUnreadable') };
		default: {
			const autoExec = openActions(product, read.project).map((action) => action.label);
			// The signature is never verified here, so its publisher is never trusted.
			return { kind: read.project.signature.signed ? 'signed-untrusted' : 'disabled', autoExec };
		}
	}
}
