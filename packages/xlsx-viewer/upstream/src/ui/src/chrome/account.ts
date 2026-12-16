import { html } from 'lit';
import { OfficeElement, controlStyles } from '../base';
import { definer } from '../registry';
import {
	DEFAULT_OFFICE_PROFILE,
	OFFICE_AVATAR_SWATCHES,
	profileInitials,
	sanitizeOfficeProfile,
	type OfficeProfile,
} from './account-profile';
import css from './account.css?raw';

/** A host-supplied signed-in person: shown instead of the local profile editor. */
export interface OfficeHostProfile {
	name: string;
	email?: string;
	organization?: string;
	/** An `https:` picture URL; anything else is ignored. */
	avatarUrl?: string;
	/** An `https:` link to manage the account; anything else is ignored. */
	manageUrl?: string;
	/** True when the host can sign the person out (the button fires `office-account-sign-out`). */
	canSignOut?: boolean;
}

export interface OfficeHostProfileLabels {
	heading: string;
	manage: string;
	signOut: string;
}

const httpsUrl = (value: string | undefined): string | undefined => {
	try {
		return value && new URL(value).protocol === 'https:' ? new URL(value).href : undefined;
	} catch {
		return undefined;
	}
};

/**
 * `<office-ui-account>`: User Information with avatar, display name and avatar colour. Set or read
 * `profile`; edits emit `office-profile-change`. `slot="sign-in"` hosts a product sign-in flow;
 * the default slot holds product sections (theme, product information).
 */
export class OfficeUiAccount extends OfficeElement {
	static override styles = controlStyles(css);
	private current: OfficeProfile = { ...DEFAULT_OFFICE_PROFILE };
	/** A host-supplied profile replaces the local editor with a read-only signed-in card. */
	declare hostProfile: OfficeHostProfile | undefined;
	declare hostLabels: OfficeHostProfileLabels;
	static override properties = {
		hostProfile: { attribute: false },
		hostLabels: { attribute: false },
	};

	constructor() {
		super();
		this.hostProfile = undefined;
		this.hostLabels = { heading: 'Account', manage: 'Manage Account', signOut: 'Sign Out' };
	}

	private renderHost(host: OfficeHostProfile) {
		const avatar = httpsUrl(host.avatarUrl);
		const manage = httpsUrl(host.manageUrl);
		const labels = this.hostLabels;
		return html`
			<h2>${labels.heading}</h2>
			<div class="who" part="host-profile">
				${
					avatar
						? html`<img class="avatar" alt="" src=${avatar} referrerpolicy="no-referrer" />`
						: html`<div
								class="avatar"
								aria-hidden="true"
								style="background:${this.current.avatarColor}"
								>${profileInitials({ ...this.current, displayName: host.name })}</div
							>`
				}
				<div>
					<div class="name">${host.name}</div>
					${host.email ? html`<p class="note">${host.email}</p>` : ''}
					${host.organization ? html`<p class="note">${host.organization}</p>` : ''}
				</div>
			</div>
			<div class="actions">
				${
					manage
						? html`<a href=${manage} target="_blank" rel="noopener noreferrer">${labels.manage}</a>`
						: ''
				}
				${
					host.canSignOut
						? html`<button type="button" @click=${() => this.fire('office-account-sign-out', {})}
								>${labels.signOut}</button
							>`
						: ''
				}
			</div>
			<slot name="sign-in"></slot>
			<slot></slot>
		`;
	}

	get profile(): OfficeProfile {
		return { ...this.current };
	}
	set profile(value: OfficeProfile) {
		this.current = sanitizeOfficeProfile(value);
		this.requestUpdate('profile');
	}

	private change(next: OfficeProfile): void {
		this.profile = next;
		this.fire('office-profile-change', { profile: this.profile });
	}

	private onSwatchKey(event: KeyboardEvent): void {
		const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
		if (!step) return;
		event.preventDefault();
		const colors = OFFICE_AVATAR_SWATCHES;
		const at = Math.max(0, colors.indexOf(this.current.avatarColor));
		const color = colors[(at + step + colors.length) % colors.length]!;
		this.change({ ...this.current, avatarColor: color });
		this.renderRoot.querySelector<HTMLButtonElement>(`[data-color="${color}"]`)?.focus();
	}

	protected override render() {
		if (this.hostProfile) return this.renderHost(this.hostProfile);
		const { displayName, avatarColor } = this.current;
		const known = OFFICE_AVATAR_SWATCHES.includes(avatarColor);
		return html`
			<h2>User Information</h2>
			<div class="who">
				<div class="avatar" aria-hidden="true" style="background:${avatarColor}"
					>${profileInitials(this.current)}</div
				>
				<div>
					<div class="name">${displayName || 'No display name'}</div>
					<p class="note">Stored on this device only. Never sent anywhere.</p>
				</div>
			</div>
			<label>
				Display name
				<input
					type="text"
					maxlength="64"
					autocomplete="name"
					.value=${displayName}
					@change=${(event: Event) =>
						this.change({
							...this.current,
							displayName: (event.target as HTMLInputElement).value.trim(),
						})}
				/>
			</label>
			<div id="color-label">Avatar colour</div>
			<div
				class="swatches"
				role="radiogroup"
				aria-labelledby="color-label"
				@keydown=${this.onSwatchKey}
			>
				${OFFICE_AVATAR_SWATCHES.map((color, index) => {
					const checked = color === avatarColor;
					return html`<button
						type="button"
						role="radio"
						aria-label=${color}
						aria-checked=${String(checked)}
						tabindex=${checked || (!known && index === 0) ? 0 : -1}
						data-color=${color}
						style="background:${color}"
						@click=${() => this.change({ ...this.current, avatarColor: color })}
					></button>`;
				})}
			</div>
			<slot name="sign-in"></slot>
			<slot></slot>
		`;
	}
}

export const defineAccount = definer('office-ui-account', () => OfficeUiAccount);
