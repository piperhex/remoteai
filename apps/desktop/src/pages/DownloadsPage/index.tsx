import { Modal } from 'antd';
import { isTauri } from '@tauri-apps/api/core';
import { isHostedWebApp } from '../../../../../shared/platform/localBackend';
import { DownloadWorkspace } from '../../../../../shared/downloads/desktop/DownloadWorkspace';
import { useDownloadTasks } from '../../../../../shared/downloads/useDownloadTasks';
import { authenticatedDownloadOwner } from '../../downloads/useDesktopDownloads';
import { openDesktopDownload, readDesktopMap, revealDesktopDownload } from '../../downloads/openDownload';
import type { OpenMapDownload } from '../../../../../shared/mind-map/exportDownloads';
import { LOCAL_DOWNLOAD_OWNER, useLocalGitDownloads } from '../../downloads/localGitDownloads';
import { displayText, uiText } from '../../../../../shared/localization/uiText';
import { useGuiLanguage } from '../../../../../shared/localization/useGuiLanguage';
import type { CloudAuthState } from '../../types';
import { useGuiComputers } from '../codexGui/remote/useGuiComputers';
import { useDesktopSyncHosts } from '../codexGui/syncHosts';
import '../../../../../shared/downloads/styles.css';
import styles from './index.module.less';

function confirmRemove(count?: number) {
  return new Promise<boolean>(resolve => {
    Modal.confirm({ title: count === undefined ? uiText('client.downloads.deleteDownload')
      : uiText('client.downloads.deleteSelectedTitle', { count }), width: 400,
      content: uiText('client.downloads.removeThisTaskAndItsTemporaryFilesFilesYouHave'),
      okText: uiText('client.projectBrowser.deleted'), cancelText: uiText('client.downloads.keep'),
      okButtonProps: { danger: true },
      onOk: () => { resolve(true); }, onCancel: () => { resolve(false); },
      afterClose: () => resolve(false) });
  });
}

export function DownloadsPage({ auth, onOpenMap, onBack }: {
  auth: CloudAuthState; onOpenMap?: OpenMapDownload; onBack?: () => void;
}) {
  useGuiLanguage();
  useLocalGitDownloads();
  const computers = useGuiComputers({ active: true, login: () => {},
    identity: auth.authenticated && auth.baseUrl && auth.userId
      ? { baseUrl: auth.baseUrl, userId: auth.userId } : null });
  useDesktopSyncHosts(computers);
  const owner = authenticatedDownloadOwner(auth);
  const externalOpenLabel = isTauri() ? uiText('client.filePreview.openInExternalApp')
    : isHostedWebApp ? uiText('client.downloads.saveToDevice') : undefined;
  const { tasks, busy, error, run, removeTasks } = useDownloadTasks(owner, {
    confirmRemove, openDownload: openDesktopDownload, additionalOwner: LOCAL_DOWNLOAD_OWNER,
    onOpenMap, readMap: readDesktopMap,
    revealDownload: isTauri() ? revealDesktopDownload : undefined,
  });
  return <div className={styles.page}>
    <DownloadWorkspace tasks={tasks} owner={owner} busy={!!busy} error={error} text={displayText}
      onBack={onBack} backLabel={uiText('client.mobile.back')} externalOpenLabel={externalOpenLabel}
      run={run} removeTasks={removeTasks} allowReveal={isTauri()} />
  </div>;
}
