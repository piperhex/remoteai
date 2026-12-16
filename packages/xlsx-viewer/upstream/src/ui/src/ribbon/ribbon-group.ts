import { html } from 'lit';
import { OfficeElement, controlStyles } from '../base';
import { glyph } from '../glyph';
import { definer } from '../registry';
import css from './ribbon-group.css?raw';

type GroupConfig = { launcherEvent: string; collapseEvent: string };

/** A length token resolved on `el`, in pixels (falls back when unset or not in px). */
function tokenPx(el: Element, name: string, fallback: number): number {
	const value = el.ownerDocument.defaultView?.getComputedStyle(el).getPropertyValue(name).trim();
	const px = value?.endsWith('px') ? parseFloat(value) : NaN;
	return Number.isFinite(px) ? px : fallback;
}

/**
 * Labelled group of ribbon commands: `role="group"`, `label` is the caption and name. `launcher`
 * adds Office's corner dialog launcher (`launcher="<command>"` emits `office-command`
 * `{ command }`; `launcher-label` names it; `launcher-disabled` disables it). For narrow windows
 * an overflow controller sets `data-collapsed` (the group becomes one button showing `icon` and
 * the label; activating it emits `office-ribbon-collapse-toggle`) and `data-open` (its commands
 * open in a popup at `--office-ribbon-collapse-x/-y`). The group marks itself `data-compact-row`
 * when every command is one line tall (they centre vertically) and `data-stack` when it holds only
 * small drop-down galleries (`[mode="dropdown"]` without `data-command-large`), which stack in
 * columns (`data-stack-beside` when an inline gallery sits next to them). A product may set
 * `data-stack-small` itself to stack small commands three to a column (the group never sets it). Static `launcherEvent`/`collapseEvent` and `launcherDetail()` let a product subclass
 * keep its published events.
 */
export class OfficeUiRibbonGroup extends OfficeElement {
	static launcherEvent = 'office-command';
	static collapseEvent = 'office-ribbon-collapse-toggle';
	static override styles = controlStyles(css);
	/** The group is configured by attributes, as it always was (see `OfficeElement.watched`). */
	static override watched = [
		'label',
		'launcher',
		'launcher-label',
		'launcher-disabled',
		'icon',
		'data-open',
	];
	private observer: ResizeObserver | undefined;

	/** The launcher's event detail; null emits nothing. */
	protected launcherDetail(): Record<string, unknown> | null {
		const command = this.getAttribute('launcher');
		return command ? { command } : null;
	}

	/** The registered icon on the collapsed face; a product subclass may map names. */
	protected iconName(): string {
		return this.getAttribute('icon') ?? 'grid';
	}

	override connectedCallback(): void {
		super.connectedCallback();
		this.observe();
	}

	override disconnectedCallback(): void {
		super.disconnectedCallback();
		this.observer?.disconnect();
	}

	private observe(): void {
		this.observer?.disconnect();
		// `slotchange` is asynchronous and can fire after removal: observing then would pin the
		// detached subtree (a ResizeObserver holds its targets), so never re-arm.
		if (!this.isConnected) return;
		const Observer = this.ownerDocument.defaultView?.ResizeObserver;
		if (Observer) this.observer ??= new Observer(() => this.measure());
		const slot = this.renderRoot.querySelector('slot');
		for (const el of slot?.assignedElements() ?? []) this.observer?.observe(el);
		this.measure();
	}

	private measure(): void {
		const children = [...this.children];
		const stackable = children.filter((el) => {
			const gallery = el.matches('[mode="dropdown"]') ? el : el.querySelector('[mode="dropdown"]');
			return gallery !== null && !gallery.hasAttribute('data-command-large');
		});
		this.toggleAttribute(
			'data-stack',
			stackable.length > 1 && stackable.length === children.length,
		);
		// An inline gallery beside several small drop-downs (Design > Variants): the drop-downs
		// stack in columns of three next to it, and the gallery spans the rows.
		const inline = children.filter(
			(el) => el.matches('[mode="inline"]') || el.querySelector('[mode="inline"]') !== null,
		);
		const beside =
			inline.length > 0 &&
			stackable.length > 1 &&
			stackable.length + inline.length === children.length;
		this.toggleAttribute('data-stack-beside', beside);
		for (const el of children) el.toggleAttribute('data-stack-span', beside && inline.includes(el));
		const tallest = Math.max(0, ...children.map((el) => el.getBoundingClientRect().height));
		if (tallest > 0)
			this.toggleAttribute(
				'data-compact-row',
				tallest <= tokenPx(this, '--office-ribbon-compact-row-max', 36),
			);
	}

	private onLauncher(): void {
		if (this.hasAttribute('launcher-disabled')) return;
		const detail = this.launcherDetail();
		if (detail) this.fire((this.constructor as unknown as GroupConfig).launcherEvent, detail);
	}

	/** The overflow controller listens for this and owns which popup is open. */
	private onFace(): void {
		this.fire((this.constructor as unknown as GroupConfig).collapseEvent, undefined);
	}

	/**
	 * An open collapsed group shows its commands in the top layer, so a host ancestor with a
	 * transform or layout containment cannot become the popup's containing block and shift it away
	 * from the group's button (the overflow controller places it with viewport coordinates).
	 */
	protected override updated(): void {
		const row = this.renderRoot.querySelector<HTMLElement>('.row');
		if (!row || typeof row.showPopover !== 'function') return;
		const open = this.hasAttribute('data-open') && this.hasAttribute('data-collapsed');
		if (open && !row.matches(':popover-open')) {
			row.popover = 'manual';
			row.showPopover();
		} else if (!open && row.hasAttribute('popover')) {
			if (row.matches(':popover-open')) row.hidePopover();
			// A closed popover is display:none, which would hide the group's own row.
			row.removeAttribute('popover');
		}
	}

	protected override willUpdate(): void {
		this.setAttribute('role', 'group');
		this.setAttribute('aria-label', this.getAttribute('label') ?? '');
	}

	protected override render() {
		const label = this.getAttribute('label') ?? '';
		const launcherLabel = this.getAttribute('launcher-label') ?? `${label} options`;
		return html`
			<div class="group">
				<button
					class="face"
					type="button"
					aria-haspopup="true"
					aria-label=${label}
					aria-expanded=${String(this.hasAttribute('data-open'))}
					title=${label}
					@click=${this.onFace}
					>${glyph(this.iconName(), 'face-icon')}<span>${label}</span>${glyph('chevronDown', 'chev')}</button
				>
				<div class="row">
					<slot @slotchange=${this.observe}></slot>
				</div>
				<div class="foot">
					<span class="caption">${label}</span>
					<button
						class="launcher"
						type="button"
						aria-label=${launcherLabel}
						title=${launcherLabel}
						?hidden=${!this.hasAttribute('launcher')}
						?disabled=${this.hasAttribute('launcher-disabled')}
						@click=${this.onLauncher}
						>${glyph('launcher', 'launcher-icon')}</button
					>
				</div>
			</div>
		`;
	}
}

export const defineRibbonGroup = definer('office-ui-ribbon-group', () => OfficeUiRibbonGroup);
