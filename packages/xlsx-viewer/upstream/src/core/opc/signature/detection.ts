// Moved from src/core/pptx/core/utils/signature-detection.ts (see PROVENANCE.md).
/**
 * Detect, parse, and validate digital signatures in OOXML packages.
 *
 * Digital signatures live in `_xmlsignatures/` parts:
 * - `_xmlsignatures/origin.sigs` - relationship origin
 * - `_xmlsignatures/sig1.xml`, `sig2.xml`, etc. - individual signatures
 *
 * Each signature XML follows the W3C XML-DSig spec and contains:
 * - `ds:SignedInfo` with `ds:Reference` digests
 * - `ds:SignatureValue` (base64-encoded signature)
 * - `ds:KeyInfo > ds:X509Data > ds:X509Certificate` (base64-encoded DER cert)
 */

import { partNameKey } from '../part-names';
import { DIGITAL_SIGNATURE_ORIGIN_REL_TYPE, DIGITAL_SIGNATURE_REL_TYPE } from './constants';

const signatureTypes = new Set([
	'application/vnd.openxmlformats-package.digital-signature-origin',
	'application/vnd.openxmlformats-package.digital-signature-xmlsignature+xml',
	'application/vnd.openxmlformats-package.digital-signature-certificate',
]);

export function isSignatureContentType(type: string): boolean {
	return signatureTypes.has(type.trim().toLowerCase());
}

export function isSignatureRelationship(type: string): boolean {
	return (
		type === DIGITAL_SIGNATURE_ORIGIN_REL_TYPE ||
		type === DIGITAL_SIGNATURE_REL_TYPE ||
		type ===
			'http://schemas.openxmlformats.org/package/2006/relationships/digital-signature/certificate'
	);
}

/** An origin alone warrants protecting the source, even when no signature can be verified. */
export function hasSignatureMetadata(
	paths: Iterable<string>,
	types: Iterable<string>,
	relationships: Iterable<{ type: string }>,
): boolean {
	for (const rel of relationships) if (isSignatureRelationship(rel.type)) return true;
	for (const type of types) if (isSignatureContentType(type)) return true;
	for (const path of paths) if (isSignaturePart(path)) return true;
	return false;
}

/** Result of signature detection. */
export interface SignatureDetectionResult {
	hasSignatures: boolean;
	signatureCount: number;
	signaturePaths: string[];
}

/** X.509 certificate information extracted from a signature. */
export interface SignatureCertificateInfo {
	/** Base64-encoded DER certificate data. */
	certificateBase64: string;
	/** Issuer distinguished name (CN, O, etc.) if parseable. */
	issuer?: string;
	/** Subject distinguished name (CN, O, etc.) if parseable. */
	subject?: string;
	/** Certificate serial number as hex string. */
	serialNumber?: string;
	/** Not-before validity date (ISO string). */
	validFrom?: string;
	/** Not-after validity date (ISO string). */
	validTo?: string;
}

/** Status of a digital signature. */
export type SignatureStatus = 'valid' | 'invalid' | 'expired' | 'unknownCA' | 'unverified';

/** Parsed digital signature with certificate info and validation status. */
export interface ParsedSignature {
	/** Path to the signature XML in the ZIP. */
	signaturePath: string;
	/** The canonicalized signing method algorithm URI. */
	signatureMethod?: string;
	/** The digest method algorithm URI from the first reference. */
	digestMethod?: string;
	/** Base64-encoded signature value. */
	signatureValue?: string;
	/** Certificate information, if X.509 data was found. */
	certificate?: SignatureCertificateInfo;
	/** Signature validation status. */
	status: SignatureStatus;
	/** Reference URIs and their digest values. */
	references: SignatureReference[];
}

/** A single ds:Reference in the SignedInfo. */
export interface SignatureReference {
	/** The URI identifying the signed part. */
	uri: string;
	/** The digest method algorithm. */
	digestMethod?: string;
	/** Base64-encoded digest value. */
	digestValue?: string;
}

/** The path prefix for all digital signature parts in an OOXML package. */
export const SIGNATURE_PART_PREFIX = '_xmlsignatures/';

/**
 * Whether a package part (a zip entry path, with or without the leading slash, any case) is a
 * digital signature part: the origin, a signature, or their relationships.
 */
export function isSignaturePart(path: string): boolean {
	return partNameKey(path).startsWith(SIGNATURE_PART_PREFIX);
}

/**
 * Detect digital signatures by checking for `_xmlsignatures/` paths in the ZIP entries.
 */
export function detectDigitalSignatures(zipEntryPaths: string[]): SignatureDetectionResult {
	const sigPaths = zipEntryPaths.filter(
		(path) => isSignaturePart(path) && partNameKey(path).endsWith('.xml'),
	);

	return {
		hasSignatures: sigPaths.length > 0,
		signatureCount: sigPaths.length,
		signaturePaths: sigPaths,
	};
}

/**
 * Get the list of ZIP entry paths that should be removed to strip signatures.
 * Includes all `_xmlsignatures/` entries (XML, .sigs, .rels, etc.).
 */
export function getSignaturePathsToStrip(zipEntryPaths: string[]): string[] {
	return zipEntryPaths.filter(isSignaturePart);
}

// ── XML Signature Parsing ─────────────────────────────────────────────────

/**
 * Find a child element by local name in an XML object, ignoring namespace prefixes.
 */
function findByLocalName(
	parent: Record<string, unknown> | undefined,
	localName: string,
): Record<string, unknown> | undefined {
	if (!parent) {
		return undefined;
	}
	if (parent[localName] !== undefined && typeof parent[localName] === 'object') {
		return parent[localName] as Record<string, unknown>;
	}
	for (const key of Object.keys(parent)) {
		const parts = key.split(':');
		if (parts[parts.length - 1] === localName && typeof parent[key] === 'object') {
			return parent[key] as Record<string, unknown>;
		}
	}
	return undefined;
}

/**
 * Find a scalar child value by local name.
 */
function findScalarByLocalName(
	parent: Record<string, unknown> | undefined,
	localName: string,
): string | undefined {
	if (!parent) {
		return undefined;
	}
	if (parent[localName] !== undefined) {
		const v = parent[localName];
		if (typeof v === 'string') {
			return v;
		}
		if (typeof v === 'number' || typeof v === 'boolean') {
			return String(v);
		}
		if (typeof v === 'object' && v !== null && '#text' in (v as Record<string, unknown>)) {
			return String((v as Record<string, unknown>)['#text']);
		}
	}
	for (const key of Object.keys(parent)) {
		const parts = key.split(':');
		if (parts[parts.length - 1] === localName) {
			const v = parent[key];
			if (typeof v === 'string') {
				return v;
			}
			if (typeof v === 'number' || typeof v === 'boolean') {
				return String(v);
			}
			if (typeof v === 'object' && v !== null && '#text' in (v as Record<string, unknown>)) {
				return String((v as Record<string, unknown>)['#text']);
			}
		}
	}
	return undefined;
}

/**
 * Find all children matching a local name.
 */
function findAllByLocalName(
	parent: Record<string, unknown> | undefined,
	localName: string,
): Array<Record<string, unknown>> {
	if (!parent) {
		return [];
	}
	for (const key of Object.keys(parent)) {
		const parts = key.split(':');
		if (parts[parts.length - 1] === localName) {
			const v = parent[key];
			if (Array.isArray(v)) {
				return v as Array<Record<string, unknown>>;
			}
			if (typeof v === 'object' && v !== null) {
				return [v as Record<string, unknown>];
			}
		}
	}
	return [];
}

/**
 * Parse a single ds:Signature XML document into structured signature info.
 *
 * @param signatureXml - The parsed XML object (from fast-xml-parser).
 * @param signaturePath - Path to the sig*.xml file in the ZIP.
 * @returns Parsed signature info with certificate data and unverified status.
 */
export function parseSignatureXml(
	signatureXml: Record<string, unknown>,
	signaturePath: string,
): ParsedSignature {
	const signature = findByLocalName(signatureXml, 'Signature');
	const signedInfo = findByLocalName(signature, 'SignedInfo');

	// Extract signature method
	const sigMethodNode = findByLocalName(signedInfo, 'SignatureMethod');
	const signatureMethod = sigMethodNode?.['@_Algorithm'] as string | undefined;

	// Extract signature value
	const signatureValue = findScalarByLocalName(signature, 'SignatureValue')?.replace(/\s+/g, '');

	// Extract references
	const references: SignatureReference[] = [];
	const refNodes = findAllByLocalName(signedInfo, 'Reference');
	for (const ref of refNodes) {
		const uri = String(ref['@_URI'] || '');
		const dmNode = findByLocalName(ref, 'DigestMethod');
		const digestMethod = dmNode?.['@_Algorithm'] as string | undefined;
		const digestValue = findScalarByLocalName(ref, 'DigestValue')?.replace(/\s+/g, '');
		references.push({
			uri,
			...(digestMethod === undefined ? {} : { digestMethod }),
			...(digestValue === undefined ? {} : { digestValue }),
		});
	}

	// Extract digest method from first reference
	const digestMethod = references[0]?.digestMethod;

	// Extract X.509 certificate info
	const keyInfo = findByLocalName(signature, 'KeyInfo');
	const x509Data = findByLocalName(keyInfo, 'X509Data');
	let certificate: SignatureCertificateInfo | undefined;

	if (x509Data) {
		const certBase64 = findScalarByLocalName(x509Data, 'X509Certificate')?.replace(/\s+/g, '');
		if (certBase64) {
			// Extract issuer and subject from X509IssuerSerial if available
			const issuerSerial = findByLocalName(x509Data, 'X509IssuerSerial');
			const issuer = findScalarByLocalName(issuerSerial, 'X509IssuerName');
			const serialNumber = findScalarByLocalName(issuerSerial, 'X509SerialNumber');
			const subject = findScalarByLocalName(x509Data, 'X509SubjectName');

			certificate = {
				certificateBase64: certBase64,
				...(issuer ? { issuer } : {}),
				...(subject ? { subject } : {}),
				...(serialNumber ? { serialNumber } : {}),
			};
		}
	}

	// Determine initial status - certificate expired check
	let status: SignatureStatus = 'unverified';
	if (certificate?.validTo) {
		const expiry = new Date(certificate.validTo);
		if (expiry < new Date()) {
			status = 'expired';
		}
	}

	return {
		signaturePath,
		...(signatureMethod === undefined ? {} : { signatureMethod }),
		...(digestMethod === undefined ? {} : { digestMethod }),
		...(signatureValue === undefined ? {} : { signatureValue }),
		...(certificate === undefined ? {} : { certificate }),
		status,
		references,
	};
}

/**
 * Outcome of {@link verifySignatureDigests}. Deliberately distinct from
 * {@link SignatureStatus} so a digest check cannot be mistaken for trust.
 *
 * - `digestsMatch`: every reference was checked and its digest matched.
 * - `invalid`: a digest mismatched, or a referenced part is missing.
 * - `unverified`: nothing could be (fully) checked: no references, no Web
 *   Crypto, or a reference was skipped (missing URI or digest value, unknown
 *   digest algorithm).
 */
export type SignatureDigestStatus = 'digestsMatch' | 'invalid' | 'unverified';

/**
 * Check a signature's digest references against actual document content.
 *
 * This is an integrity check of the referenced parts only. It does NOT verify
 * `ds:SignatureValue`, the signed-info canonicalization, the certificate chain,
 * validity dates or revocation, so a `digestsMatch` result says nothing about
 * who signed the package. Never present it as "signature valid".
 *
 * Every reference must be checked: a reference without URI or digest value, or
 * with an unknown digest algorithm, makes the result `unverified`; a referenced
 * part that cannot be found makes it `invalid` (the signed content is gone).
 *
 * @param signature - The parsed signature to check.
 * @param getPartContent - Function that retrieves part content by URI.
 */
export async function verifySignatureDigests(
	signature: ParsedSignature,
	getPartContent: (uri: string) => Promise<ArrayBuffer | undefined>,
): Promise<SignatureDigestStatus> {
	if (!signature.references.length) {
		return 'unverified';
	}
	if (typeof globalThis.crypto?.subtle === 'undefined') {
		return 'unverified';
	}

	let checked = 0;
	let skipped = false;
	for (const ref of signature.references) {
		if (!ref.digestValue || !ref.uri) {
			skipped = true;
			continue;
		}

		const algo = ref.digestMethod?.toLowerCase() || '';
		let hashAlgo: AlgorithmIdentifier;
		if (algo.includes('sha256') || algo.includes('sha-256')) {
			hashAlgo = 'SHA-256';
		} else if (algo.includes('sha512') || algo.includes('sha-512')) {
			hashAlgo = 'SHA-512';
		} else if (algo.includes('sha1') || algo.includes('sha-1')) {
			hashAlgo = 'SHA-1';
		} else {
			skipped = true;
			continue;
		}

		const content = await getPartContent(ref.uri);
		if (!content) {
			return 'invalid';
		}

		try {
			const digest = await crypto.subtle.digest(hashAlgo, content);
			if (arrayBufferToBase64(digest) !== ref.digestValue) {
				return 'invalid';
			}
			checked++;
		} catch {
			return 'unverified';
		}
	}

	return checked > 0 && !skipped ? 'digestsMatch' : 'unverified';
}

/**
 * Convert an ArrayBuffer to a base64 string.
 */
function arrayBufferToBase64(buffer: ArrayBuffer): string {
	const bytes = new Uint8Array(buffer);
	let binary = '';
	for (let i = 0; i < bytes.byteLength; i++) {
		binary += String.fromCharCode(bytes[i]!);
	}
	return btoa(binary);
}
