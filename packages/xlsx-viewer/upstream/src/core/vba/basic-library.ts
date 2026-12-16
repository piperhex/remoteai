import type JSZip from 'jszip';
import { declaredEntrySize } from '../opc/zip-limits';
import { decodeXmlBytesStrict } from '../xml/decode-strict';
import { elements, hasNonXml, named, parseXml } from '../xml/index';
import { BASIC_IDENTIFIER, readBasicPart } from './basic-source';
import { DEFAULT_VBA_MODEL_LIMITS as limits } from './limits';

export interface BasicModuleSelection {
	readonly name: string;
	/** Defaults to the document's local Standard library. */
	readonly library?: string;
}

const MANIFEST_NS = 'urn:oasis:names:tc:opendocument:xmlns:manifest:1.0';
const XLINK = 'http://www.w3.org/1999/xlink';
export const LIBRARY = 'http://openoffice.org/2000/library';
const MANIFEST = 'META-INF/manifest.xml';
export const CATALOG = 'Basic/script-lc.xml';
const SIGNATURE = /^META-INF\/[^/]*signatures\.xml$/i;

// Only LibreOffice's two exact prolog markers. Never fetch or emit DTDs.
const CATALOG_MARKER =
	/^(\s*(?:<\?xml\s[^?]*\?>\s*)?)<!DOCTYPE library:libraries PUBLIC "-\/\/OpenOffice\.org\/\/DTD OfficeDocument 1\.0\/\/EN" "libraries\.dtd">/;
const LIBRARY_MARKER =
	/^(\s*(?:<\?xml\s[^?]*\?>\s*)?)<!DOCTYPE library:library PUBLIC "-\/\/OpenOffice\.org\/\/DTD OfficeDocument 1\.0\/\/EN" "library\.dtd">/;

export function groupBasicModules(modules: readonly BasicModuleSelection[]) {
	if (!Array.isArray(modules) || !modules.length || modules.length > limits.maxModules)
		throw new Error('Expected a non-empty, bounded list of Basic modules.');
	const groups = new Map<string, string[]>();
	const names = new Set<string>();
	const libraries = new Set<string>();
	for (const { name, library = 'Standard' } of modules) {
		if (
			typeof name !== 'string' ||
			typeof library !== 'string' ||
			!BASIC_IDENTIFIER.test(name) ||
			!BASIC_IDENTIFIER.test(library)
		)
			throw new Error('Invalid Basic module or library name.');
		const key = library.toLowerCase();
		if (!groups.has(library)) {
			if (libraries.has(key)) throw new Error('Ambiguous Basic library name.');
			libraries.add(key);
			groups.set(library, []);
		}
		const id = key + '/' + name.toLowerCase();
		if (names.has(id)) throw new Error('Duplicate Basic module selection.');
		names.add(id);
		groups.get(library)!.push(name);
	}
	return groups;
}

function metadataReader(zip: JSZip) {
	let bytes = 0;
	const declared = new Set<string>();
	const account = (path: string) => {
		const part = zip.file(path);
		if (!part || (path !== MANIFEST && !declared.has(path)))
			throw new Error('Missing or undeclared Basic package part: ' + path);
		const size = declaredEntrySize(part);
		bytes += size;
		if (size > limits.maxStreamBytes || bytes > limits.maxTotalBytes)
			throw new Error('Basic package parts exceed their size limit.');
		return part;
	};
	const read = async (path: string, local: 'manifest' | 'libraries' | 'library') => {
		let xml = decodeXmlBytesStrict(await account(path).async('uint8array'));
		if (local !== 'manifest')
			xml = xml.replace(local === 'library' ? LIBRARY_MARKER : CATALOG_MARKER, '$1');
		const root = parseXml(xml, {
			label: 'Basic package metadata',
			limits: { maxNodes: limits.maxEntries * 4 },
			warningsAsErrors: true,
		}).documentElement;
		if (!root || !named(root, local, local === 'manifest' ? MANIFEST_NS : LIBRARY, false))
			throw new Error('Unexpected Basic package metadata.');
		return root;
	};
	return { read, account, declared };
}

/** Accept only a local library declared in the catalog and its own module list. */
function index(parent: Element, local: 'library' | 'element') {
	const items = new Map<string, Element>();
	const keys = new Set<string>();
	for (const element of elements(parent)) {
		const name = element.getAttributeNS(LIBRARY, 'name');
		if (
			!named(element, local, LIBRARY, false) ||
			!name ||
			keys.has(name.toLowerCase()) ||
			elements(element).length
		)
			throw new Error('Unexpected or ambiguous Basic library metadata.');
		keys.add(name.toLowerCase());
		items.set(name, element);
	}
	return items;
}

async function inspect(zip: JSZip, type: string) {
	if (Object.keys(zip.files).some((path) => SIGNATURE.test(path)))
		throw new Error('Cannot copy Basic modules from a signed document.');
	const metadata = metadataReader(zip);
	const manifest = await metadata.read(MANIFEST, 'manifest');
	let rootType: string | null | undefined;
	for (const entry of elements(manifest)) {
		const path = entry.getAttributeNS(MANIFEST_NS, 'full-path');
		if (
			!named(entry, 'file-entry', MANIFEST_NS, false) ||
			!path ||
			elements(entry).length ||
			SIGNATURE.test(path)
		)
			throw new Error('Unsupported, encrypted or signed document manifest.');
		const media = entry.getAttributeNS(MANIFEST_NS, 'media-type');
		if (path === '/') {
			if (rootType !== undefined) throw new Error('Duplicate manifest root entry.');
			rootType = media;
		}
		if (!path.startsWith('Basic/') || path.endsWith('/')) continue;
		if (media !== 'text/xml' || metadata.declared.has(path))
			throw new Error('Unsupported or duplicate Basic package entry.');
		metadata.declared.add(path);
	}
	if (rootType !== type) throw new Error('Expected a document manifest.');
	if (!zip.file('content.xml')) throw new Error('Missing document.');
	const catalog =
		!zip.file(CATALOG) && !metadata.declared.size
			? new Map<string, Element>()
			: index(await metadata.read(CATALOG, 'libraries'), 'library');
	return { ...metadata, catalog };
}

type PackageMetadata = Awaited<ReturnType<typeof inspect>>;

async function localLibrary(metadata: PackageMetadata, library: string) {
	const descriptor = metadata.catalog.get(library);
	if (
		!descriptor ||
		descriptor.getAttributeNS(LIBRARY, 'link') !== 'false' ||
		descriptor.hasAttributeNS(XLINK, 'href')
	)
		return;
	const root = await metadata.read('Basic/' + library + '/script-lb.xml', 'library');
	if (root.getAttributeNS(LIBRARY, 'name') !== library)
		throw new Error('Unexpected Basic library name.');
	if (
		root.getAttributeNS(LIBRARY, 'passwordprotected') !== 'false' ||
		root.getAttributeNS(LIBRARY, 'readonly') !== 'false' ||
		root.hasAttributeNS(XLINK, 'href')
	)
		return;
	return index(root, 'element');
}

/** Inspect the catalog and library lists only. No script source, event
 * bindings, external links or password-protected module content is opened. */
export async function listBasicLibraries(zip: JSZip, type: string) {
	const metadata = await inspect(zip, type);
	const result: { library: string; name: string }[] = [];
	if (metadata.catalog.size > limits.maxModules) throw new Error('Too many Basic libraries.');
	for (const library of metadata.catalog.keys()) {
		if (library.length > 255 || !BASIC_IDENTIFIER.test(library)) continue;
		const modules = await localLibrary(metadata, library);
		if (!modules) continue;
		for (const [name, item] of modules) {
			if (item.hasAttributeNS(XLINK, 'href') || name.length > 255 || !BASIC_IDENTIFIER.test(name))
				continue;
			if (result.length >= limits.maxModules) throw new Error('Too many Basic modules.');
			metadata.account('Basic/' + library + '/' + name + '.xml');
			result.push({ library, name });
		}
	}
	return result;
}

/** Only inflate explicitly selected standard modules. Reading a library never grants trust. */
export async function readBasicLibraries(
	zip: JSZip,
	type: string,
	groups: ReadonlyMap<string, readonly string[]>,
) {
	const metadata = await inspect(zip, type);
	let chars = 0;
	const libraries = new Map<string, Map<string, string>>();
	for (const [library, names] of groups) {
		const modules = await localLibrary(metadata, library);
		if (!modules) throw new Error('Expected a listed, unprotected local Basic library.');
		const folder = 'Basic/' + library + '/';
		const sources = new Map<string, string>();
		libraries.set(library, sources);
		for (const name of names) {
			const item = modules.get(name);
			if (!item || item.hasAttributeNS(XLINK, 'href'))
				throw new Error('Expected a listed, local Basic module.');
			const path = folder + name + '.xml';
			metadata.account(path);
			const text = await readBasicPart(zip, name, library, 1024);
			chars += text.length;
			if (chars > limits.maxTotalChars || hasNonXml(text))
				throw new Error('Invalid or oversized Basic source.');
			sources.set(name, text);
		}
	}
	return libraries;
}
