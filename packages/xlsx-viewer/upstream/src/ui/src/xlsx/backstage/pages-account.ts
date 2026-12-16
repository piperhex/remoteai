/**
 * File > Account: the host-supplied profile (`customization.account`, nothing is fetched) on the
 * shared `<office-ui-account>`, then the storage linked through the host's `fileProviders`
 * ("Connected services").
 */
import { defineConnectedServices, type OfficeUiConnectedServices } from '../../controls';
import { defineAccount, type OfficeUiAccount } from '../../chrome/account';
import { connectedServicesLabels } from '../../files/connected-services-labels';
import { heading, type PageContext } from './parts';
import { EMPTY_EXCEL_CUSTOMIZATION } from '../customization';

export function renderAccount(page: PageContext): void {
	const { t, host, doc } = page;
	const profile = (host.customization?.() ?? EMPTY_EXCEL_CUSTOMIZATION).account;
	let services: OfficeUiConnectedServices | undefined;
	if (host.fileProviders?.().length) {
		defineConnectedServices();
		services = doc.createElement('office-ui-connected-services') as OfficeUiConnectedServices;
		services.providers = host.fileProviders?.() ?? [];
		services.labels = connectedServicesLabels(t);
	}
	if (!profile) {
		page.content.replaceChildren(heading(page, t('Account')), ...(services ? [services] : []));
		return;
	}
	defineAccount();
	const account = doc.createElement('office-ui-account') as OfficeUiAccount;
	account.hostProfile = {
		name: profile.name,
		...(profile.email ? { email: profile.email } : {}),
		...(profile.organization ? { organization: profile.organization } : {}),
		...(profile.avatarUrl ? { avatarUrl: profile.avatarUrl } : {}),
		...(profile.manageUrl ? { manageUrl: profile.manageUrl } : {}),
		...(profile.signOut ? { canSignOut: true } : {}),
	};
	account.hostLabels = {
		heading: t('Account'),
		manage: t('Manage Account'),
		signOut: t('Sign Out'),
	};
	account.addEventListener('office-account-sign-out', () => profile.signOut?.());
	if (services) account.append(services);
	page.content.replaceChildren(account);
}
