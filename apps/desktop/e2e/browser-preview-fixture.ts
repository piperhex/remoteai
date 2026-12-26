import { fromByteArray, toByteArray } from 'base64-js';
import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';
import { browserRequest, conflict } from './project-browser-fixture';
import { PROJECT_FILE_CHUNK_BYTES, type ProjectBrowserRequest, type ProjectFileUpload }
  from '../../../shared/project-browser/protocol';
import type { ProjectFilesResponse } from '../../../shared/remote-chat/projectFiles';
import { previewMimeType, filePreviewKind } from '../../../shared/file-preview/kinds';

const files = new Map<string, Uint8Array>();
const transfers = new Map<string, string>();
const uploads = new Map<string, Uint8Array>();
export const previewReads: object[] = [];
export function setPreviewFiles(values: Record<string, string>) {
  for (const [name, base64] of Object.entries(values)) files.set(name, toByteArray(base64));
}

interface Request { operation: string; path?: string; cwd?: string; directory?: string;
  presentationPackage?: boolean; chunk?: { offset: number; length: number };
  upload?: ProjectFileUpload; revision?: string;
  id?: string; offset?: number; length?: number }

function presentation(path: string, bytes: Uint8Array) {
  return { path, kind: 'presentation', size: bytes.length, revision: bytesToHex(sha256(bytes)),
    readOnly: new URLSearchParams(location.search).has('readOnlyOffice'), presentationPackage: true };
}

function writePresentation(request: Request, name: string, bytes: Uint8Array) {
  const upload = request.upload!;
  if (upload.cancel) { uploads.delete(upload.token); return; }
  const original = presentation(request.path!, bytes);
  if (original.readOnly || conflict || original.revision !== request.revision) {
    throw new Error('client.projectBrowser.thisFileChangedElsewhereCopyYourEditsBeforeReloadingIt');
  }
  const draft = uploads.get(upload.token) ?? new Uint8Array(upload.size);
  const part = toByteArray(upload.data);
  draft.set(part, upload.offset);
  if (!upload.finish) { uploads.set(upload.token, draft); return { received: upload.offset + part.length }; }
  uploads.delete(upload.token);
  files.set(name, draft);
  return presentation(request.path!, draft);
}

export async function previewBrowserRequest<T>(request: Request): Promise<T> {
  const name = request.path?.split('/').at(-1) ?? '';
  const bytes = files.get(name);
  if (request.operation === 'projectFiles' && (!request.directory || request.directory === request.cwd)) {
    const result = await browserRequest<ProjectFilesResponse>(request as ProjectBrowserRequest);
    return { ...result, entries: [...result.entries, ...[...files.keys()].map(name => ({ name,
      path: `${request.cwd}/${name}`, directory: false }))] } as T;
  }
  if (request.operation === 'projectFileWrite' && bytes && request.upload?.presentation) {
    return writePresentation(request, name, bytes) as T;
  }
  if (request.operation === 'projectFileRead' && bytes) {
    if (request.chunk) {
      const { offset, length } = request.chunk;
      return { data: fromByteArray(bytes.subarray(offset, offset + length)) } as T;
    }
    if (request.presentationPackage && /\.pptx$/i.test(name) && bytes[0] === 0x50 && bytes[1] === 0x4b
      && !new URLSearchParams(location.search).has('legacyOffice')) {
      const data = fromByteArray(bytes.subarray(0, PROJECT_FILE_CHUNK_BYTES));
      return { ...presentation(request.path!, bytes), data } as T;
    }
    const kind = filePreviewKind(name);
    const text = kind === 'markdown' || kind === 'html';
    const inlineImage = kind === 'image' && new URLSearchParams(location.search).has('inlineImages');
    if (inlineImage) return { path: request.path, kind: 'image', size: bytes.length, readOnly: true,
      image: `data:${previewMimeType(name)};base64,${fromByteArray(bytes)}`, revision: 'fixture' } as T;
    return { path: request.path, kind: text ? 'text' : 'binary', size: bytes.length,
      text: text ? new TextDecoder().decode(bytes) : undefined, readOnly: !text, revision: 'fixture' } as T;
  }
  if (request.operation === 'downloadOpen' && bytes) {
    const id = crypto.randomUUID(); transfers.set(id, name);
    return { id, size: bytes.length, name, mimeType: previewMimeType(name) } as T;
  }
  if (request.operation === 'fileRead') {
    previewReads.push(request);
    const data = files.get(transfers.get(request.id!)!)!;
    return { offset: request.offset,
      data: fromByteArray(data.subarray(request.offset!, request.offset! + request.length!)) } as T;
  }
  if (request.operation === 'fileClose') { transfers.delete(request.id!); return undefined as T; }
  return browserRequest<T>(request as ProjectBrowserRequest);
}
