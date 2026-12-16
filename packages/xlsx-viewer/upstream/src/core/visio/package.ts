import { inflateRawCapped } from '../opc/inflate-raw';
import { parseReadOnlyXml, parseXml, xmlEncodingOf } from '../xml/index';
import {
	DEFAULTS,
	VisioPackageError,
	fail,
	safePath,
	decodePath,
	crc32,
	type Entry,
	type VisioPackageLimits,
	type VisioPackageRelationship,
} from './package-common';
import { inspectZipHeaders } from '../opc/zip-headers';
import { inspectXml } from './xml-validation';
import { operationMemory, type VisioMemoryBudget } from './memory-budget';
export {
	VisioPackageError,
	type VisioPackageLimits,
	type VisioPackageRelationship,
} from './package-common';

function resolveTarget(source: string, target: string): string {
	const decoded = decodePath(target);
	if (!decoded || /[\\:#?%\u0000-\u001f\u007f]/.test(decoded) || decoded.startsWith('//'))
		fail('INVALID_RELATIONSHIP', 'Unsafe internal relationship target');
	const parts = decoded.startsWith('/') ? [] : decodePath(source).split('/').slice(0, -1);
	for (const part of decoded.split('/')) {
		if (!part || part === '.') continue;
		if (part === '..') {
			if (!parts.length) fail('INVALID_RELATIONSHIP', 'Relationship escapes package root');
			parts.pop();
		} else parts.push(part);
	}
	return safePath(parts.join('/'));
}

/** Reject an updated container before storage if it exceeds the reader's archive limits. */
export async function assertVisioPackageFits(bytes: Uint8Array): Promise<void> {
	await VisioPackage.openReadOnly(bytes);
}

/** Read-only, bounded OPC access. External relationship targets are never fetched. */
export class VisioPackage {
	private readonly cache = new Map<string, Promise<Element>>();
	private readonly relationshipCache = new Map<
		string,
		Promise<Map<string, VisioPackageRelationship>>
	>();
	private readonly byteCache = new Map<string, Promise<Uint8Array>>();
	private readonly decodedNames = new Map<string, string>();
	private noted: Set<string> | undefined;
	private totalOutput = 0;
	private totalXmlNodes = 0;
	/** The budget of the read or edit that opened this package, shared with its other packages. */
	readonly memory: VisioMemoryBudget;
	/** Estimated heap of the XML this package has parsed, one copy of each part. */
	xmlHeap = 0;
	private constructor(
		/** The validated archive, owned by this reader; parts inflate from it on first read. */
		private readonly bytes: Uint8Array,
		private readonly entries: Map<string, Entry>,
		private readonly limits: VisioPackageLimits,
		private readonly deadline: number,
		inputBytes: number,
		/** Copies of each part the reader may hold: an edit copies what it changes. */
		private readonly copies: 1 | 2,
		private readonly parsePartXml: typeof parseXml | typeof parseReadOnlyXml,
	) {
		this.memory = operationMemory(limits, inputBytes);
		for (const entry of entries.values())
			if (!entry.directory) this.decodedNames.set(decodePath(entry.name), entry.name);
	}
	private check = () => {
		if (Date.now() >= this.deadline)
			fail('LIMIT_RUNTIME', 'Visio package processing deadline exceeded');
	};

	static async open(
		input: Uint8Array | ArrayBuffer,
		options: Partial<VisioPackageLimits> = {},
		copies: 1 | 2 = 1,
		parsePartXml: typeof parseXml | typeof parseReadOnlyXml = parseXml,
	): Promise<VisioPackage> {
		const limits = { ...DEFAULTS, ...options };
		for (const value of Object.values(limits))
			if (!Number.isFinite(value) || value <= 0)
				fail('INVALID_LIMITS', 'Package limits must be finite positive numbers');
		const deadline = Date.now() + limits.maxRuntimeMs;
		const check = () => {
			if (Date.now() >= deadline)
				fail('LIMIT_RUNTIME', 'Visio package processing deadline exceeded');
		};
		const source = input instanceof Uint8Array ? input : new Uint8Array(input);
		if (source.byteLength > limits.maxInputBytes) fail('LIMIT_INPUT', 'ZIP input exceeds limit');
		// Own the bytes so the caller cannot mutate names or sizes after validation.
		const bytes = new Uint8Array(source);
		try {
			// One reader validates every central and local header; parts are inflated from the
			// entries it recorded, so no second zip parser can see different names or sizes.
			const entries = inspectZipHeaders(bytes, limits, fail, check);
			check();
			return new VisioPackage(
				bytes,
				entries,
				limits,
				deadline,
				bytes.byteLength,
				copies,
				parsePartXml,
			);
		} catch (error) {
			if (error instanceof VisioPackageError) throw error;
			return fail(
				'INVALID_ZIP',
				`Invalid ZIP: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}
	/** Open a package whose XML trees will only be read. */
	static openReadOnly(
		input: Uint8Array | ArrayBuffer,
		options: Partial<VisioPackageLimits> = {},
	): Promise<VisioPackage> {
		return VisioPackage.open(input, options, 1, parseReadOnlyXml);
	}

	/** Gives back what this reader charged for parsed XML once none of its parts is referenced. */
	releaseXml(): void {
		this.memory.used -= this.xmlHeap * this.copies;
		this.xmlHeap = 0;
	}
	/** The memory budget this reader was opened with (`maxXmlHeapBytes`). */
	get maxXmlHeapBytes(): number {
		return this.limits.maxXmlHeapBytes;
	}
	get xmlNodeCount(): number {
		return this.totalXmlNodes;
	}

	/**
	 * Starts noting every part this package is asked about (read, listed in a relationship, or
	 * checked for). The returned function stops noting and gives each part with a print of its
	 * declared CRC-32 and size (empty when absent), which is what {@link printOf} compares.
	 */
	record(): () => [string, string][] {
		const noted = new Set<string>();
		this.noted = noted;
		return () => {
			if (this.noted === noted) this.noted = undefined;
			return [...noted].sort().map((path) => [path, this.printOf(path)]);
		};
	}
	/** The declared CRC-32 and size of a part, or an empty string when the package lacks it. */
	printOf(path: string): string {
		const entry = this.entries.get(path);
		return entry && !entry.directory ? `${entry.crc}:${entry.size}` : '';
	}

	has(path: string): boolean {
		this.noted?.add(path);
		return this.entries.get(path)?.directory === false;
	}
	paths(): string[] {
		return [...this.entries.values()]
			.filter((entry) => !entry.directory)
			.map((entry) => entry.name);
	}

	async readXml(path: string, expectedRoot?: string): Promise<Element> {
		this.check();
		this.noted?.add(path);
		safePath(path);
		let pending = this.cache.get(path);
		if (!pending) {
			pending = this.loadXml(path);
			this.cache.set(path, pending);
		}
		const root = await pending;
		this.check();
		if (expectedRoot && root.localName !== expectedRoot)
			fail('INVALID_XML', `Expected ${expectedRoot} root in ${path}, found ${root.nodeName}`);
		return root;
	}

	/** Validated declared size, so resource-specific limits can reject before inflation. */
	getPartByteLength(path: string): number {
		this.check();
		this.noted?.add(path);
		safePath(path);
		const entry = this.entries.get(path);
		if (!entry || entry.directory) fail('MISSING_PART', `Missing package part: ${path}`);
		return entry.size;
	}
	/** Shared package-owned bytes. Treat the returned buffer as immutable. */
	async readBytes(path: string): Promise<Uint8Array> {
		this.check();
		this.noted?.add(path);
		safePath(path);
		let pending = this.byteCache.get(path);
		if (!pending) {
			pending = this.loadBytes(path);
			this.byteCache.set(path, pending);
		}
		const bytes = await pending;
		this.check();
		return bytes;
	}

	private async loadBytes(path: string): Promise<Uint8Array> {
		const entry = this.entries.get(path);
		if (!entry || entry.directory) return fail('MISSING_PART', `Missing package part: ${path}`);
		this.check();
		const raw = this.bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressed);
		let result: Uint8Array;
		if (entry.method === 0) {
			// The headers hold a stored entry's size to its declared one, within every limit. A copy:
			// a part must not keep the whole archive alive.
			result = raw.slice();
		} else {
			const limits = this.limits;
			const ratioBound = Math.max(1, entry.compressed) * limits.maxCompressionRatio;
			const leftOfTotal = limits.maxTotalBytes - this.totalOutput;
			const inflate = (cap: number, overflow: (produced: number) => Error) => {
				try {
					return inflateRawCapped(raw, Math.max(0, cap), overflow, {
						maxTransientBytes: limits.maxEntryBytes,
					});
				} catch (error) {
					if (error instanceof VisioPackageError) throw error;
					return fail('INVALID_ZIP', `Cannot inflate ${path}: ${String(error)}`);
				}
			};
			// Inflating stops at the declared size. An entry that runs past it is inflated again up to
			// the nearest limit, at most `maxEntryBytes`, only to name the limit it breaks.
			const pastDeclared = new VisioPackageError(
				'ZIP_MISMATCH',
				`Actual ZIP entry exceeds declared size: ${path}`,
			);
			try {
				result = inflate(Math.min(entry.size, leftOfTotal), () => pastDeclared);
			} catch (error) {
				if (error !== pastDeclared) throw error;
				const limit = Math.min(limits.maxEntryBytes, leftOfTotal, ratioBound);
				inflate(limit, (produced) => {
					if (produced > limits.maxEntryBytes)
						return new VisioPackageError(
							'LIMIT_ENTRY',
							`Actual inflated entry exceeds limit: ${path}`,
						);
					if (produced > leftOfTotal)
						return new VisioPackageError('LIMIT_TOTAL', 'Actual inflated ZIP total exceeds limit');
					return new VisioPackageError(
						'LIMIT_RATIO',
						`Actual ZIP compression ratio exceeds limit: ${path}`,
					);
				});
				throw pastDeclared;
			}
		}
		this.totalOutput += result.byteLength;
		this.check();
		if (result.byteLength !== entry.size || (crc32(result) ^ 0xffffffff) >>> 0 !== entry.crc)
			fail('ZIP_MISMATCH', `Inflated size or CRC mismatch: ${path}`);
		return result;
	}

	private async loadXml(path: string): Promise<Element> {
		const bytes = await this.readBytes(path);
		try {
			const encoding = xmlEncodingOf(bytes);
			const xml = new TextDecoder(encoding, { fatal: true }).decode(bytes);
			const before = this.memory.used;
			this.totalXmlNodes += inspectXml(
				xml,
				this.limits,
				this.check,
				encoding,
				this.memory,
				this.copies,
			);
			this.xmlHeap += (this.memory.used - before) / this.copies;
			if (this.totalXmlNodes > this.limits.maxTotalXmlNodes)
				fail(
					'LIMIT_XML_TOTAL',
					`This drawing has more than ${this.limits.maxTotalXmlNodes} XML nodes in all, more than this viewer can open.`,
				);
			// Text editability distinguishes comments from plain text. The light reader drops
			// comments, so preserve them in the full tree when the source has any.
			const parse = xml.includes('<!--') ? parseXml : this.parsePartXml;
			const root = parse(xml, { label: 'VSDX' }).documentElement;
			this.check();
			return root;
		} catch (error) {
			if (error instanceof VisioPackageError) throw error;
			return fail(
				'INVALID_XML',
				`Invalid XML in ${path}: ${error instanceof Error ? error.message : String(error)}`,
			);
		}
	}

	async relationships(sourcePart: string): Promise<Map<string, VisioPackageRelationship>> {
		this.check();
		if (this.noted && sourcePart) {
			const slash = sourcePart.lastIndexOf('/');
			this.noted.add(`${sourcePart.slice(0, slash + 1)}_rels/${sourcePart.slice(slash + 1)}.rels`);
		} else this.noted?.add('_rels/.rels');
		let pending = this.relationshipCache.get(sourcePart);
		if (!pending) {
			pending = this.loadRelationships(sourcePart);
			this.relationshipCache.set(sourcePart, pending);
		}
		return pending;
	}
	private async loadRelationships(
		sourcePart: string,
	): Promise<Map<string, VisioPackageRelationship>> {
		this.check();
		if (sourcePart) safePath(sourcePart);
		const slash = sourcePart.lastIndexOf('/');
		const path = sourcePart
			? `${sourcePart.slice(0, slash + 1)}_rels/${sourcePart.slice(slash + 1)}.rels`
			: '_rels/.rels';
		const result = new Map<string, VisioPackageRelationship>();
		if (!this.has(path)) return result;
		if (sourcePart && !this.has(sourcePart))
			fail('INVALID_RELATIONSHIP', `Missing relationship source: ${sourcePart}`);
		const root = await this.readXml(path, 'Relationships');
		if (root.namespaceURI !== 'http://schemas.openxmlformats.org/package/2006/relationships')
			fail('INVALID_RELATIONSHIP', 'Invalid relationships namespace');
		for (const node of Array.from(root.childNodes)) {
			this.check();
			if (node.nodeType !== 1) continue;
			const element = node as Element;
			if (element.localName !== 'Relationship' || element.namespaceURI !== root.namespaceURI)
				fail('INVALID_RELATIONSHIP', 'Invalid relationship element');
			const id = element.getAttribute('Id'),
				type = element.getAttribute('Type'),
				target = element.getAttribute('Target');
			const mode = element.getAttribute('TargetMode') || 'Internal';
			if (!id || !type || !target || (mode !== 'Internal' && mode !== 'External') || result.has(id))
				fail('INVALID_RELATIONSHIP', 'Missing, duplicate, or invalid relationship attributes');
			const resolved = mode === 'Internal' ? resolveTarget(sourcePart, target) : target;
			const actual = mode === 'Internal' ? this.decodedNames.get(resolved) : undefined;
			if (mode === 'Internal' && !actual)
				fail('INVALID_RELATIONSHIP', `Missing relationship target: ${resolved}`);
			if (actual) this.noted?.add(actual);
			result.set(id, { id, type, target: actual ?? resolved, mode });
		}
		return result;
	}
}
