import { stripNonXml } from '../../xml/xml-chars';
import { stripUnsafeLabel } from '../../text/safe-label';
import { NS, buildXml, children, first, parseXml, type XmlElement } from '../../xml/index';
import { guidFrom } from './comment-ids';
import { XML_HEADER } from './xml-out';

const accountKey = (person: XmlElement): string =>
	`${person.getAttribute('providerId') || 'None'}|${person.getAttribute('userId') ?? ''}`.toUpperCase();

/** Retain source account identities, including people who share a display name. */
export class PersonRegistry {
	private readonly names = new Map<string, string>();
	private readonly byName = new Map<string, string>();
	private readonly identities = new Map<string, string>();
	private readonly added = new Map<string, string>();
	private readonly retained = new Map<string, string>();
	/** `providerId` and `userId` of mentioned people, as the host's directory names them. */
	private readonly accounts = new Map<string, { userId: string; providerId: string }>();
	private readonly byAccount = new Map<string, string>();
	constructor(
		existing?: ReadonlyMap<string, string>,
		private readonly source?: string,
	) {
		for (const [id, name] of existing ?? []) {
			this.names.set(id, name);
			this.identities.set(id.toUpperCase(), id);
			if (!this.byName.has(name)) this.byName.set(name, id);
		}
		if (source)
			for (const person of children(parseXml(source).documentElement, 'person', NS.tc)) {
				const id = person.getAttribute('id');
				if (id) this.byAccount.set(accountKey(person), id);
			}
	}
	get changed(): boolean {
		return this.added.size > 0;
	}
	/** Bring referenced account records along with a thread copied from another workbook. */
	retain(records: Readonly<Record<string, string>> | undefined): void {
		for (const [sourceId, xml] of Object.entries(records ?? {})) {
			const known = this.identities.get(sourceId.toUpperCase());
			if (known && (this.source || this.retained.has(known))) continue;
			const node = parseXml(xml).documentElement;
			if (
				node.localName !== 'person' ||
				node.namespaceURI !== NS.tc ||
				node.getAttribute('id')?.toUpperCase() !== sourceId.toUpperCase()
			)
				continue;
			const name = node.getAttribute('displayName') ?? '';
			const id = known ?? node.getAttribute('id')!;
			this.retained.set(id, xml);
			if (!this.byAccount.has(accountKey(node))) this.byAccount.set(accountKey(node), id);
			this.names.set(id, name);
			this.identities.set(id.toUpperCase(), id);
			this.added.set(id, name);
			if (!this.byName.has(name)) this.byName.set(name, id);
		}
	}
	/**
	 * The person for a mention: the existing record of that account (`userId` and `providerId`), or a
	 * new one that keeps the account the host's directory gave (Excel records `AD` accounts and `None`).
	 */
	mentioned(name: string, userId?: string, providerId?: string): string {
		name = stripUnsafeLabel(name).trim();
		if (!userId && !providerId) return this.id(name);
		const account = {
			userId: stripUnsafeLabel(userId ?? '').trim() || name,
			providerId: stripUnsafeLabel(providerId ?? '').trim() || 'None',
		};
		const key = `${account.providerId}|${account.userId}`.toUpperCase();
		const known = this.byAccount.get(key);
		if (known) return known;
		let index = 0;
		let id = guidFrom(`person:${key}`);
		while (this.identities.has(id.toUpperCase())) id = guidFrom(`person:${key}:${++index}`);
		this.names.set(id, name);
		this.identities.set(id.toUpperCase(), id);
		this.byAccount.set(key, id);
		this.accounts.set(id, account);
		this.added.set(id, name);
		if (!this.byName.has(name)) this.byName.set(name, id);
		return id;
	}
	id(name: string, preferred?: string): string {
		const preferredId = preferred ? this.identities.get(preferred.toUpperCase()) : undefined;
		if (preferredId && this.names.get(preferredId) === name) return preferredId;
		let id = this.byName.get(name);
		if (!id) {
			let index = 0;
			id = guidFrom(`person:${name}`);
			while (this.identities.has(id.toUpperCase())) id = guidFrom(`person:${name}:${++index}`);
			this.byName.set(name, id);
			this.names.set(id, name);
			this.identities.set(id.toUpperCase(), id);
			this.added.set(id, name);
		}
		return id;
	}
	xml(): string {
		if (this.source && !this.changed) return this.source;
		const doc = parseXml(
			this.source ?? `${XML_HEADER}<personList xmlns="${NS.tc}" xmlns:x="${NS.x}"/>`,
		);
		const root = doc.documentElement;
		for (const [id, name] of this.source ? this.added : this.names) {
			const retained = this.retained.get(id);
			if (retained) {
				root.insertBefore(
					doc.importNode(parseXml(retained).documentElement, true),
					first(root, 'extLst', NS.tc) ?? null,
				);
				continue;
			}
			const person = doc.createElementNS(NS.tc, root.prefix ? `${root.prefix}:person` : 'person');
			const account = this.accounts.get(id) ?? { userId: name, providerId: 'None' };
			for (const [key, value] of Object.entries({
				id,
				displayName: name,
				...account,
			})) {
				person.setAttribute(key, stripNonXml(value));
			}
			root.insertBefore(person, first(root, 'extLst', NS.tc) ?? null);
		}
		return buildXml(doc);
	}
}
