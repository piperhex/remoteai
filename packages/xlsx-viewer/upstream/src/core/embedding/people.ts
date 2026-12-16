import { stripUnsafeLabel } from '../text/safe-label';

/**
 * The host's people directory: who a user may @mention in a comment. The editors never look
 * people up themselves and make no network request for it; a host that wants mentions supplies
 * a provider (its own search, behind its own sign-in) as `customization.people`. Without one,
 * typing `@` stays plain text.
 */

/** One person a provider offers. */
export interface PersonRecord {
	/** The host's stable key for the person (any non-empty text). */
	id: string;
	/** The name inserted after the `@` and shown in the comment. */
	displayName: string;
	/** The account id a file records for the person (Excel's `userId`); defaults to the name. */
	userId?: string;
	/**
	 * The identity provider a file records (Excel's `providerId`: `AD`, `Windows Live`, `None`). Any
	 * short label is written as given; absent means `None`.
	 */
	providerId?: string;
	email?: string;
	/** An `https:` or `data:image/` URL of a portrait; the editor does not fetch it for you. */
	avatarUrl?: string;
}

/** What a search is given. */
export interface PeopleSearchOptions {
	/** The text typed after the `@` (may be empty: offer the people most likely to be wanted). */
	readonly query: string;
	/** The most results the editor will show. */
	readonly limit: number;
	/** Aborted when the user keeps typing or closes the list; a provider may stop early. */
	readonly signal: AbortSignal;
}

/** The people-directory contract of `customization.people`. */
export interface PeopleDirectoryProvider {
	/** People whose name or address matches `query`, best first. May be asynchronous. */
	search(options: PeopleSearchOptions): readonly PersonRecord[] | Promise<readonly PersonRecord[]>;
}

/** The most results shown and the longest text a record may carry (a provider is untrusted code). */
export const PEOPLE_RESULT_LIMIT = 8;
const FIELD_LIMIT = 256;

/** A one-line, bounded, non-empty label with controls and bidi overrides removed. */
const text = (value: unknown, max = FIELD_LIMIT): string | undefined => {
	if (typeof value !== 'string' || value.length > max) return undefined;
	const clean = stripUnsafeLabel(value).trim();
	return clean || undefined;
};

const safeAvatar = (value: unknown): string | undefined => {
	const url = text(value, 2048);
	return url && /^(?:https:\/\/|data:image\/(?:png|jpeg|gif|webp);base64,)/i.test(url)
		? url
		: undefined;
};

/**
 * The records of a provider's answer that are usable, bounded and deduplicated by id: names are
 * single-line text, an unsafe avatar URL is dropped, and anything past `limit` is ignored.
 */
export function normalizePersonRecords(raw: unknown, limit = PEOPLE_RESULT_LIMIT): PersonRecord[] {
	if (!Array.isArray(raw)) return [];
	const seen = new Set<string>();
	const out: PersonRecord[] = [];
	for (const item of raw) {
		if (out.length >= limit) break;
		if (typeof item !== 'object' || item === null) continue;
		const record = item as Record<string, unknown>;
		const id = text(record.id);
		const displayName = text(record.displayName)?.replace(/\s+/gu, ' ').trim();
		if (!id || !displayName || seen.has(id)) continue;
		seen.add(id);
		const userId = text(record.userId);
		const providerId = text(record.providerId);
		const email = text(record.email);
		const avatarUrl = safeAvatar(record.avatarUrl);
		out.push({
			id,
			displayName,
			...(userId ? { userId } : {}),
			...(providerId ? { providerId } : {}),
			...(email ? { email } : {}),
			...(avatarUrl ? { avatarUrl } : {}),
		});
	}
	return out;
}
