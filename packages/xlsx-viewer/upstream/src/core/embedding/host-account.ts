// The signed-in person and the help links a host gives an editor. The host owns sign-in and the
// destinations; the editors fetch nothing and open a link only when the user clicks it.

/** The signed-in person File > Account shows. */
export interface HostAccountProfile {
	name: string;
	email?: string;
	organization?: string;
	/** An `https:` picture URL the host chose; shown as given, without a referrer. */
	avatarUrl?: string;
	/** Where the host manages the account (opened in a new tab when set). */
	manageUrl?: string;
	/** Host sign-out; the button shows only when this is set. */
	signOut?: () => void;
}

/** A Help tab entry: an `https:` or `mailto:` URL, or a host callback. */
export type HostHelpLink = string | (() => void);

/** The Help tab's host links: each button shows only when the host gives its link. */
export interface HostHelpLinks {
	help?: HostHelpLink;
	training?: HostHelpLink;
	feedback?: HostHelpLink;
}
