import type { Command, RibbonControl } from 'ooxml-core/xlsx/ui';
import {
	defineGallery,
	type OfficeUiGallery,
	type OfficeGalleryPickEvent,
	type OfficeGallerySection,
} from '../../ribbon/gallery';
import { tagCommand, type RenderScope } from './controls';
import { describeDisabled, disabledReason } from './disabled-reason';

/** Adapt the immutable shared state to the older mutable Excel ribbon contract. */
export function gallerySections(sections: readonly OfficeGallerySection[]) {
	return sections.map((section) => ({
		columns: section.columns,
		tileWidth: section.tileWidth,
		tileHeight: section.tileHeight,
		...(section.title !== undefined ? { title: section.title } : {}),
		items: section.items.map((item) => ({
			id: item.id,
			label: item.label,
			...(item.preview !== undefined ? { preview: item.preview } : {}),
			...(item.applied !== undefined ? { applied: item.applied } : {}),
		})),
	}));
}

/** Thin command adapter over the shared gallery used by PowerPoint. */
export function renderSharedGallery(
	scope: RenderScope,
	control: Extract<RibbonControl, { kind: 'gallery' }>,
	command: Command,
): HTMLElement {
	const { ctx, doc } = scope;
	defineGallery(doc.defaultView?.customElements);
	const gallery = doc.createElement('office-ui-gallery') as OfficeUiGallery;
	gallery.classList.add('xve-ribbon-gallery');
	if (command.icon) gallery.setAttribute('icon', command.icon);
	tagCommand(gallery, command);
	gallery.addEventListener('office-gallery-pick', (event) => {
		const pick = event as OfficeGalleryPickEvent;
		// A tile's context menu entry (a pen's Delete Pen) runs the command with the entry's id.
		void ctx.commands.run(command.id, pick.detail.action ?? pick.detail.itemId);
	});
	const update = () => {
		gallery.state = {
			id: command.id,
			label: ctx.t(command.label),
			disabled: !ctx.commands.isEnabled(command.id),
			sections: control.sections?.(ctx) ?? [],
		};
		tagCommand(gallery, command);
		const trigger = gallery.querySelector<HTMLButtonElement>('.trigger');
		if (trigger) {
			tagCommand(trigger, command);
			describeDisabled(
				trigger,
				ctx.t(command.label),
				trigger.disabled ? disabledReason(ctx, command) : undefined,
			);
		}
	};
	scope.updates.push(update);
	const { loadSections } = control;
	if (loadSections) {
		// What the sections draw with loads once, as the user reaches for the gallery.
		const load = () => {
			gallery.removeEventListener('pointerenter', load);
			gallery.removeEventListener('focusin', load);
			loadSections(ctx).then(
				() => {
					if (gallery.isConnected) update();
				},
				() => {
					gallery.addEventListener('pointerenter', load);
					gallery.addEventListener('focusin', load);
				},
			);
		};
		gallery.addEventListener('pointerenter', load);
		gallery.addEventListener('focusin', load);
	}
	return gallery;
}
