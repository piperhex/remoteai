// SmartArt in the Excel editor: Insert > SmartArt, the SmartArt Design commands and the shared text
// pane (`SmartArtTextPaneController`, as in Word), wired to the core's edit session
// (`editSmartArt`, `changeSmartArtLayout`, `insertSmartArt`), so every change is one undoable step.
// The definitions a new or re-laid-out diagram needs come from `ooxml-core/diagram/builtin`,
// loaded on first use (its layouts are large). The commands and their labels are the shared
// SmartArt Design list of `ooxml-core/diagram/ui`, which Word's tab is built from too. The text
// pane and the SmartArt engine load on first use (`smartart-loader.ts`); until then the pane is
// an empty, hidden placeholder in its place beside the grid.
import {
	DIAGRAM_DESIGN_COMMANDS,
	type DiagramDesignCommandKey,
	type DiagramInsertPreset,
} from 'ooxml-core/diagram/ui';
import { pictureAnchorAt } from 'ooxml-core/xlsx';
import {
	activeSmartArt,
	editing,
	icon,
	target,
	type Command,
	type EditorContext,
} from 'ooxml-core/xlsx/ui';
import type { SmartArtTextPaneController } from '../smartart/text-pane-controller';
import { loadSmartArtKit, type SmartArtKit } from './smartart-loader';

/** Excel's default SmartArt size in CSS pixels (about 5 by 3 inches). */
const DEFAULT_SIZE = { width: 480, height: 280 };

// The built-in colour and style definitions (`ooxml-core/diagram/builtin`), loaded once the
// SmartArt Design galleries are offered, so a pick normally applies at once.
type StyleLibrary = typeof import('ooxml-core/diagram/builtin');
let styleLibrary: StyleLibrary | undefined;
let styleLibraryLoad: Promise<StyleLibrary> | undefined;
const loadStyleLibrary = (): Promise<StyleLibrary> =>
	(styleLibraryLoad ??= import('ooxml-core/diagram/builtin').then(
		(module) => (styleLibrary = module),
	));

const ICONS: Record<DiagramDesignCommandKey, Parameters<typeof icon>[0]> = {
	addAfter: 'smartArtAddShape',
	addBefore: 'smartArtAddShape',
	addAbove: 'smartArtAddShape',
	addBelow: 'smartArtAddShape',
	textPane: 'smartArtTextPane',
	promote: 'smartArtPromote',
	demote: 'smartArtDemote',
	moveUp: 'smartArtMoveUp',
	moveDown: 'smartArtMoveDown',
	changeLayout: 'smartArtLayout',
};

/** The command id of a SmartArt Design command (`smartart.addAfter`, ...). */
export const smartArtCommandId = (key: DiagramDesignCommandKey): string => `smartart.${key}`;

/** Each editor's pane placeholder, and its controller once the SmartArt UI has loaded. */
interface SmartArtSlot {
	readonly pane: HTMLElement;
	controller?: XlsxSmartArtController;
	ready?: Promise<XlsxSmartArtController> | undefined;
}
const slots = new WeakMap<EditorContext, SmartArtSlot>();
const controllerOf = (ctx: EditorContext) => slots.get(ctx)?.controller;

/** The editor's controller, loading the SmartArt UI first when needed. */
function ensureController(ctx: EditorContext): Promise<XlsxSmartArtController> | undefined {
	const slot = slots.get(ctx);
	if (!slot) return undefined;
	if (slot.controller) return Promise.resolve(slot.controller);
	slot.ready ??= loadSmartArtKit().then(
		(kit) => (slot.controller ??= new XlsxSmartArtController(ctx, kit, slot.pane)),
		(error: unknown) => {
			slot.ready = undefined;
			throw error;
		},
	);
	return slot.ready;
}

class XlsxSmartArtController {
	readonly text: SmartArtTextPaneController;

	constructor(
		private readonly ctx: EditorContext,
		private readonly kit: SmartArtKit,
		pane: HTMLElement,
	) {
		this.text = new kit.SmartArtTextPaneController(
			ctx.host.ownerDocument,
			{
				nodes: () => activeSmartArt(ctx)?.smartArt.nodes,
				edit: (edit) => {
					const t = target(ctx);
					const found = activeSmartArt(ctx);
					if (!t || !found || ctx.readOnly()) return undefined;
					const result = t.session.editSmartArt(t.sheet, found.index, edit);
					return result.changed ? (result.nodeId ?? '') : undefined;
				},
				setText: (id, text) => {
					const t = target(ctx);
					const found = activeSmartArt(ctx);
					if (t && found && !ctx.readOnly())
						t.session.editSmartArt(t.sheet, found.index, { kind: 'text', nodeId: id, text });
				},
				toggled: (open) => {
					ctx.requestRender();
					if (!open) ctx.grid()?.focus();
				},
			},
			'xve-smartart-text-pane',
			pane,
		);
		this.relocalize();
	}

	run(key: DiagramDesignCommandKey): void {
		if (key === 'textPane') return this.text.setOpen(!this.text.open);
		if (key === 'changeLayout') return void this.relayout();
		this.text.runCommand(key);
		this.ctx.grid()?.focus();
	}

	private async definitions() {
		return import('ooxml-core/diagram/builtin');
	}

	private async layoutOf(preset: DiagramInsertPreset) {
		const builtin = await this.definitions();
		const layoutId = builtin.builtinLayoutIdForPreset(preset.layout);
		if (!layoutId) throw new Error('The SmartArt layouts could not be loaded.');
		return { builtin, layoutId, layoutXml: builtin.loadBuiltinSmartArtLayoutXml(layoutId) };
	}

	async insert(): Promise<void> {
		const ctx = this.ctx;
		const preset = await this.kit.chooseSmartArt(ctx);
		const t = target(ctx);
		if (!preset || !t || ctx.readOnly()) return;
		const { builtin, layoutId, layoutXml } = await this.layoutOf(preset);
		const index = t.session.insertSmartArt(t.sheet, {
			anchor: pictureAnchorAt(t.active, DEFAULT_SIZE.width, DEFAULT_SIZE.height),
			layoutId,
			family: preset.family,
			layoutXml,
			colorsId: builtin.BUILTIN_SMARTART_COLORS_ID,
			colorsXml: builtin.BUILTIN_SMARTART_COLORS_XML,
			quickStyleId: builtin.BUILTIN_SMARTART_QUICK_STYLE_ID,
			quickStyleXml: builtin.BUILTIN_SMARTART_QUICK_STYLE_XML,
			// Excel starts every shape empty, showing its "[Text]" placeholder.
			items: preset.defaultItems.map(() => ''),
		});
		ctx.selection.set({ drawing: index });
		this.text.select(activeSmartArt(ctx)?.smartArt.nodes[0]?.id ?? null);
		this.text.setOpen(true);
	}

	private async relayout(): Promise<void> {
		const ctx = this.ctx;
		const preset = await this.kit.chooseSmartArt(ctx);
		const t = target(ctx);
		const found = activeSmartArt(ctx);
		if (!preset || !t || !found || ctx.readOnly()) return;
		const { layoutId, layoutXml } = await this.layoutOf(preset);
		t.session.changeSmartArtLayout(t.sheet, found.index, {
			layoutId,
			family: preset.family,
			layoutXml,
		});
	}

	refresh(): void {
		this.text.sync();
	}

	relocalize(): void {
		this.text.setLabels((key) => this.ctx.t(key));
	}
}

/** Creates the editor's SmartArt controller; its text pane goes beside the grid. */
export function createSmartArtController(ctx: EditorContext) {
	const pane = ctx.host.ownerDocument.createElement('office-ui-smartart-text-pane');
	pane.className = 'xve-smartart-text-pane';
	pane.hidden = true;
	slots.set(ctx, { pane });
	return {
		element: pane,
		refresh: () => controllerOf(ctx)?.refresh(),
		relocalize: () => controllerOf(ctx)?.relocalize(),
		/** A new workbook: the pane closes. */
		reset: () => controllerOf(ctx)?.text.reset(),
	};
}

/** The SmartArt Design commands and Insert > SmartArt. */
export function smartArtCommands(): Command[] {
	const design = DIAGRAM_DESIGN_COMMANDS.map((command) =>
		editing({
			id: smartArtCommandId(command.key),
			label: command.label,
			icon: icon(ICONS[command.key]),
			lock: 'objects',
			enabled: (ctx) => !!activeSmartArt(ctx),
			...(command.key === 'textPane'
				? { checked: (ctx: EditorContext) => controllerOf(ctx)?.text.open ?? false }
				: {}),
			run: async (ctx) => (await ensureController(ctx))?.run(command.key),
		}),
	);
	return [
		...design,
		...(['colors', 'style'] as const).map((kind) =>
			editing({
				id: `smartart.${kind}`,
				label: kind === 'colors' ? 'Change Colors' : 'SmartArt Styles',
				icon: icon('smartArt'),
				lock: 'objects',
				enabled: (ctx) => {
					const active = !!activeSmartArt(ctx);
					if (active && !styleLibrary) void loadStyleLibrary().catch(() => undefined);
					return active;
				},
				run: async (ctx, arg) => {
					const found = activeSmartArt(ctx);
					const t = target(ctx);
					if (!found || !t || typeof arg !== 'string') return;
					// The built-in catalogue comes with the SmartArt UI, and the format edit runs in the
					// core's SmartArt engine it loads with: a shown diagram has loaded both.
					const [{ builtinSmartArtFormatChange }, kit] = await Promise.all([
						styleLibrary ?? loadStyleLibrary(),
						loadSmartArtKit(),
					]);
					// A built-in id, or a model scheme or intensity (`monochromatic2`, `moderate`).
					const id = kit.appliedDiagramNativeId(kind, `${kind}/${arg}`);
					const choice =
						kind === 'colors' ? kit.findDiagramNativeColor(id) : kit.findDiagramNativeStyle(id);
					if (!choice) return;
					t.session.formatSmartArt(
						t.sheet,
						found.index,
						builtinSmartArtFormatChange(kind, choice.uniqueId),
					);
				},
			}),
		),
		editing({
			id: 'insert.smartart',
			label: 'SmartArt',
			icon: icon('smartArt'),
			lock: 'objects',
			run: async (ctx) => {
				try {
					await (await ensureController(ctx))?.insert();
				} catch (error) {
					ctx.toast(ctx.t(error instanceof Error ? error.message : String(error)), 'error');
				}
			},
		}),
	];
}
