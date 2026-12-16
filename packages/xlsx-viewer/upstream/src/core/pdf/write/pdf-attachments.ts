import { md5 } from '../../digest';
import { pdfDate } from './pdf-archive';
import { pdfLiteral } from './pdf-fonts';
import { pdfName, pdfTextString, type PdfObjectSink } from './pdf-structure';

const RELATIONSHIPS = ['Source', 'Data', 'Alternative', 'Supplement', 'Unspecified'] as const;

export interface PdfAttachment {
	name: string;
	mimeType: string;
	data: Uint8Array;
	relationship: (typeof RELATIONSHIPS)[number];
	description?: string;
	modifiedAt?: Date;
}

export function attachmentIssue(
	file: PdfAttachment,
	names: ReadonlySet<string>,
): string | undefined {
	if (!file.name?.trim() || /[\u0000-\u001f\\/]/.test(file.name))
		return 'An attachment needs a valid file name.';
	if (names.has(file.name)) return `Attachment "${file.name}" has a duplicate file name.`;
	if (!/^[\w!#$&^.+-]+\/[\w!#$&^.+-]+$/.test(file.mimeType))
		return `Attachment "${file.name}" needs a MIME type.`;
	if (!(file.data instanceof Uint8Array) || !RELATIONSHIPS.includes(file.relationship))
		return `Attachment "${file.name}" needs bytes and a valid associated-file relationship.`;
	if (file.modifiedAt && !Number.isFinite(file.modifiedAt.getTime()))
		return `Attachment "${file.name}" has an invalid modification date.`;
	return undefined;
}

export function writeAssociatedFiles(
	sink: PdfObjectSink,
	files: readonly PdfAttachment[],
	date: Date,
): string {
	if (!files.length) return '';
	const refs: string[] = [];
	const names: { key: string; ref: string }[] = [];
	for (const file of files) {
		const data = sink.allocate();
		const spec = sink.allocate();
		const checksum = Array.from(md5(file.data), (byte) => byte.toString(16).padStart(2, '0')).join(
			'',
		);
		sink.stream(
			data,
			`/Type /EmbeddedFile /Subtype ${pdfName(file.mimeType)} /Params << /Size ${file.data.length} /ModDate ${pdfLiteral(pdfDate(file.modifiedAt ?? date))} /CheckSum <${checksum}> >>`,
			file.data,
		);
		const name = pdfTextString(file.name);
		const fallback = pdfLiteral(file.name.replace(/[^\x20-\x7e]/g, '_'));
		const description = file.description ? ` /Desc ${pdfTextString(file.description)}` : '';
		sink.object(
			spec,
			`<< /Type /Filespec /F ${fallback} /UF ${name} /AFRelationship /${file.relationship} /EF << /F ${data} 0 R /UF ${data} 0 R >>${description} >>`,
		);
		const ref = `${spec} 0 R`;
		refs.push(ref);
		// The name tree sorts the underlying string bytes. Printable ASCII precedes the
		// UTF-16 byte order mark, and UTF-16BE sorts by code unit.
		const key = name.startsWith('<') ? '\uffff' + file.name : file.name;
		names.push({ key, ref: `${name} ${ref}` });
	}
	names.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	return ` /AF [${refs.join(' ')}] /Names << /EmbeddedFiles << /Names [${names.map(({ ref }) => ref).join(' ')}] >> >>`;
}
