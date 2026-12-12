import { Descriptions, Modal } from 'antd';
import { useRef, useState } from 'react';
import { enqueueChatGptInstaller } from '../../../../../shared/browser/downloads/websiteDownloads';
import type { ChatGptUpdate } from '../../downloads/chatGptUpdate';
import { LOCAL_DOWNLOAD_OWNER } from '../../downloads/localGitDownloads';
import type { Translate } from '../../i18n';

interface Props {
  update: ChatGptUpdate;
  onClose: () => void;
  onQueued: () => void;
  t: Translate;
}

export function ChatGptUpdateDialog({ update, onClose, onQueued, t }: Props) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const working = useRef(false);
  async function confirm() {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setFailed(false);
    try {
      await enqueueChatGptInstaller(LOCAL_DOWNLOAD_OWNER, update.installer);
      onQueued();
    } catch { setFailed(true); }
    finally { working.current = false; setBusy(false); }
  }
  return <Modal open width={400} title={t('chatGptUpdate.available')} okText={t('chatGptUpdate.download')}
    cancelText={t('update.later')} confirmLoading={busy} cancelButtonProps={{ disabled: busy }}
    closable={!busy} maskClosable={!busy} keyboard={!busy}
    onOk={() => void confirm()} onCancel={() => { if (!working.current) onClose(); }}>
    <Descriptions column={1} size="small" items={[
      { key: 'current', label: t('update.currentVersion'), children: update.version },
      { key: 'target', label: t('update.latestVersion'), children: <strong>{update.installer.version}</strong> },
    ]} />
    {failed && <p role="alert">{t('chatGptUpdate.queueFailed')}</p>}
  </Modal>;
}
