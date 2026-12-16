import type { DrawingObject, ShapeNode } from 'ooxml-core/xlsx';
import {
	canHideDrawing,
	drawingHidden,
	sheetLocked,
	target,
	type EditorContext,
} from 'ooxml-core/xlsx/ui';
import {
	selectDrawing,
	selectGroupChild,
	selectedDrawings,
	selectedGroupChild,
} from './drawing-selection';
import { selectionPaneFrame } from '../chrome/selection-pane';

const panes = new WeakMap<EditorContext, () => void>();

export function toggleSelectionPane(ctx: EditorContext): void {
	panes.get(ctx)?.();
}

function drawingName(ctx: EditorContext, drawing: DrawingObject, index: number): string {
	const name = drawing.kind === 'unsupported' ? drawing.shape?.name : drawing.name;
	return name || ctx.t('Object {number}', { number: index + 1 });
}

interface PaneChild {
	name: string;
	path: number[];
	children: PaneChild[];
}

function groupItems(ctx: EditorContext, shape: ShapeNode, parent: number[] = []): PaneChild[] {
	return (shape.children ?? []).map((child, index) => {
		const path = [...parent, index];
		return {
			name: child.name || ctx.t('Object {number}', { number: index + 1 }),
			path,
			children: groupItems(ctx, child, path),
		};
	});
}

export function createSelectionPane(ctx: EditorContext) {
	const doc = ctx.host.ownerDocument;
	const {
		element,
		heading,
		close,
		list,
		hide: dismiss,
	} = selectionPaneFrame(doc, () => ctx.grid()?.focus());
	element.className = 'xve-selection-pane';
	close.className = 'xve-icon-button';

	const childList = (
		items: PaneChild[],
		drawing: number,
		parentName: string,
		level = 2,
	): HTMLUListElement => {
		const nested = doc.createElement('ul');
		nested.className = 'xve-selection-group';
		nested.setAttribute('role', 'group');
		nested.setAttribute('aria-label', parentName);
		const picked = selectedGroupChild(ctx);
		const chosen = picked?.drawing === drawing ? picked.path.join('.') : undefined;
		for (const item of [...items].reverse()) {
			const li = doc.createElement('li');
			li.setAttribute('aria-level', String(level));
			const button = doc.createElement('button');
			button.type = 'button';
			button.dataset.drawingIndex = String(drawing);
			button.dataset.groupPath = item.path.join('.');
			button.textContent = item.name;
			button.setAttribute('aria-pressed', String(item.path.join('.') === chosen));
			button.addEventListener('click', () => {
				if (target(ctx)?.ws.drawings[drawing]) {
					selectDrawing(ctx, drawing, false);
					selectGroupChild(ctx, drawing, item.path);
				}
			});
			li.append(button);
			if (item.children.length) li.append(childList(item.children, drawing, item.name, level + 1));
			nested.append(li);
		}
		return nested;
	};

	let lastSignature = '';
	const refresh = () => {
		if (element.hidden) return;
		const t = target(ctx);
		if (!t) {
			element.hidden = true;
			return;
		}
		const title = ctx.t('Selection Pane');
		heading.textContent = title;
		element.setAttribute('aria-label', title);
		close.setAttribute('aria-label', ctx.t('Close'));
		const entries = t.ws.drawings.map((drawing, index) => ({
			name: drawingName(ctx, drawing, index),
			hideable: canHideDrawing(drawing),
			hidden: drawingHidden(drawing),
			items:
				drawing.kind === 'unsupported' && drawing.shape?.kind === 'group'
					? groupItems(ctx, drawing.shape)
					: [],
		}));
		const canEdit = !ctx.readOnly() && !sheetLocked(ctx, 'objects');
		const selected = selectedDrawings(ctx);
		const child = selectedGroupChild(ctx)?.path.join('.');
		const signature = JSON.stringify([t.sheet, entries, selected, child, ctx.locale(), canEdit]);
		if (signature === lastSignature) return;
		lastSignature = signature;
		const focused = ctx.root.activeElement;
		const active = focused instanceof HTMLButtonElement ? focused.dataset.drawingIndex : undefined;
		const activePath = focused instanceof HTMLButtonElement ? focused.dataset.groupPath : undefined;
		list.replaceChildren(
			...entries
				.map(({ name, hideable, hidden, items }, index) => {
					const row = doc.createElement('li');
					const button = doc.createElement('button');
					button.type = 'button';
					button.dataset.drawingIndex = String(index);
					button.textContent = name;
					button.setAttribute('aria-pressed', String(selected.includes(index)));
					button.addEventListener('click', (event) => {
						const live = target(ctx);
						const drawing = live?.ws.drawings[index];
						if (!drawing) return;
						selectDrawing(ctx, index, event.ctrlKey || event.shiftKey || event.metaKey);
						ctx.grid()?.scrollTo(drawing.anchor.from);
					});
					row.append(button);
					if (hideable) {
						const visibility = doc.createElement('button');
						visibility.className = 'xve-selection-visibility';
						visibility.type = 'button';
						visibility.disabled = !canEdit;
						const action = ctx.t(hidden ? 'Show Drawing' : 'Hide Drawing');
						visibility.title = action;
						visibility.setAttribute('aria-label', action + ': ' + name);
						visibility.dataset.drawingIndex = String(index);
						visibility.dataset.visibility = '';
						visibility.textContent = hidden ? '○' : '●';
						visibility.addEventListener('click', () => {
							const live = target(ctx);
							const drawing = live?.ws.drawings[index];
							if (!live || !drawing || ctx.readOnly() || sheetLocked(ctx, 'objects')) return;
							live.session.setDrawingHidden(live.sheet, index, !drawingHidden(drawing));
							refresh();
						});
						row.append(visibility);
					}
					if (items.length) row.append(childList(items, index, name));
					return row;
				})
				.reverse(),
		);
		if (active !== undefined) {
			const kind =
				activePath !== undefined
					? `[data-group-path="${activePath}"]`
					: focused instanceof HTMLButtonElement && focused.hasAttribute('data-visibility')
						? '[data-visibility]'
						: ':not([data-visibility]):not([data-group-path])';
			list.querySelector<HTMLElement>(`[data-drawing-index="${active}"]${kind}`)?.focus();
		}
	};
	panes.set(ctx, () => {
		if (!element.hidden) {
			dismiss();
			return;
		}
		element.hidden = false;
		refresh();
		close.focus();
	});
	return { element, refresh };
}
