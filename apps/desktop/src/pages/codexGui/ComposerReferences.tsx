import { uiText } from "../../../../../shared/localization/uiText";
import { Blocks, File, Folder, GitBranch, MessageSquare, Monitor, Smartphone, X } from "lucide-react";
import { SshIcon } from "../../../../../shared/terminal/SshIcon";
import { attachmentKey } from "../../../../../shared/conversation/attachmentTypes";
import { ImageAttachments } from './ImageAttachments';
import type { DraftImage } from './draftImages';
import { isFileImage, readFileImage, type DraftReference } from './fileImageDraft';
import styles from "./ComposerExtras.module.less";
import { ComposerAttachment } from '../../../../../shared/chat/ComposerAttachment';
import { AttachmentMetadataProvider } from './AttachmentMetadataProvider';

const referencePrefix = { file: "", folder: "", plugin: "", conversation: "@", coze: "!", ssh: '#', computer: '#@' } as const;

export function ComposerReferences({ items, images = [], disabled, active = true, onRemove, onEdit }: {
  items: DraftReference[]; images?: DraftImage[]; disabled: boolean; active?: boolean;
  onRemove: (id: string) => void; onEdit?: (id: string, url: string) => void;
}) {
  if (!items.length && !images.length) return null;
  const files = items.filter(isFileImage).map(item => ({
    id: item.path, name: item.name, url: item.annotatedUrl, file: { path: item.path, read: readFileImage },
  }));
  const references = items.filter(item => !isFileImage(item));
  return <AttachmentMetadataProvider>
    <ImageAttachments images={[...images, ...files]} active={active} disabled={disabled}
      onRemove={onRemove} onEdit={onEdit} />
    {references.length > 0 && <div className={styles.references} aria-label={uiText("client.composer.filePluginAndConversationReferences")}>
      {references.map((item) => {
        if (item.kind === 'file' || item.kind === 'folder') return <ComposerAttachment key={attachmentKey(item)}
          file={{ ...item, kind: item.kind }} t={uiText} active={active} disabled={disabled}
          onRemove={() => onRemove(attachmentKey(item))} />;
        const Icon = { plugin: Blocks, folder: Folder, file: File, conversation: MessageSquare,
          coze: GitBranch, ssh: SshIcon, computer: item.devicePlatform === 'android' ? Smartphone : Monitor }[item.kind];
        return <span className={styles.reference} key={attachmentKey(item)}>
          <Icon size={15} aria-hidden="true" /><span>{referencePrefix[item.kind]}{item.name}</span>
          <button type="button" disabled={disabled} aria-label={uiText("client.composer.removeAttachment", { value1: item.name })}
            onClick={() => onRemove(attachmentKey(item))}><X size={13} /></button>
        </span>;
      })}
    </div>}
  </AttachmentMetadataProvider>;
}
