import { attachmentKey, type AttachmentReference } from '../../../../../shared/conversation/attachmentTypes';
import type { DraftImage } from './draftImages';
import { isInlineImage } from '../../../../../shared/conversation/imageSources';
import { uiText } from '../../../../../shared/localization/uiText';
import { invoke, isDesktopApp } from '../../api/backend';

export interface DraftReference extends AttachmentReference { annotatedUrl?: string }

export function mergeDraftReferences(current: DraftReference[], additions: AttachmentReference[]) {
  const byKey = new Map(current.map(item => [attachmentKey(item), item]));
  for (const item of additions) {
    const key = attachmentKey(item);
    if (!byKey.get(key)?.annotatedUrl) byKey.set(key, item);
  }
  return [...byKey.values()];
}

export function isFileImage(item: AttachmentReference) {
  return isDesktopApp && item.kind === 'file' && /\.(png|jpe?g|webp|gif)$/i.test(item.path);
}

export async function readFileImage(path: string, variant: 'thumbnail' | 'original') {
  try {
    const { url } = await invoke<{ url: string }>('codex_gui_attachment_preview', { request: { path, variant } });
    if (isInlineImage(url)) return url;
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : cause;
    if (error === '图片过大，暂时无法预览。请缩小尺寸后重试。') {
      throw new Error(uiText('client.shared.thisImageIsTooLargeToPreviewResizeItAnd'));
    }
  }
  throw new Error(uiText('client.shared.couldNotReadTheImagePleaseChooseItAgain'));
}

export function annotatedFiles(items: DraftReference[] = []) {
  return items.flatMap(item => item.annotatedUrl ? [item.annotatedUrl] : []);
}

export function draftImageUrls(images: DraftImage[], items?: DraftReference[]) {
  return [...images.map(image => image.url ?? ''), ...annotatedFiles(items)];
}
