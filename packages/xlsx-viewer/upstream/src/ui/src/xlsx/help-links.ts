// Host-configured links (Help tab, Account): only `https:` and `mailto:` URLs are ever opened,
// always in a new context without opener or referrer. Nothing is requested until a user clicks.
import type { HostHelpLink } from 'ooxml-core/embedding';

/** `url` as an absolute URL when its scheme is allowed, otherwise undefined. */
export function safeLinkUrl(
	url: string,
	schemes: readonly string[] = ['https:', 'mailto:'],
): string | undefined {
	try {
		const parsed = new URL(url);
		return schemes.includes(parsed.protocol) ? parsed.href : undefined;
	} catch {
		return undefined;
	}
}

/** Whether a host link can be followed (a callback, or a URL with an allowed scheme). */
export const helpLinkUsable = (link: HostHelpLink | undefined): boolean =>
	typeof link === 'function' || (typeof link === 'string' && safeLinkUrl(link) !== undefined);

/** Follows a host link: runs the callback, or opens the URL in a new tab. */
export function followHelpLink(doc: Document, link: HostHelpLink | undefined): void {
	if (typeof link === 'function') return link();
	const url = link ? safeLinkUrl(link) : undefined;
	if (url) doc.defaultView?.open(url, '_blank', 'noopener,noreferrer');
}
