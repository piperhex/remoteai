import { useContext, useEffect, useRef, useState } from 'react';
import { Button } from 'antd';
import { listen } from '@tauri-apps/api/event';
import { BrowserNavigationContext } from '../../../../shared/browser/BrowserNavigationProvider';
import { downloadOrigin } from '../../../../shared/downloads/downloadFeedback';
import { downloadManager } from '../../../../shared/downloads/manager';
import { pdfDownloadAdded } from '../../../../shared/downloads/PdfDownloads';
import { NativeDownloadPreview } from '../../../../shared/downloads/previewResource';
import { PdfDownloadContext, type PdfDownload } from '../../../../shared/file-preview/PdfDownload';
import { fileResourceUrl } from '../../../../shared/file-preview/resourceAddress';
import type { BrowserResource } from '../../../../shared/file-preview/workspace/browserResources';
import { uiText } from '../../../../shared/localization/uiText';
import { invoke, isDesktopApp } from '../../../../shared/platform/localBackend';
import { browserDownloadTask, type BrowserDownloadSnapshot } from './browserDownloads';

function ConfirmPdf({ confirm }: { confirm: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const keep = async () => {
    if (busy) return;
    setBusy(true);
    try { await confirm(); }
    catch { setFailed(true); setBusy(false); }
  };
  return <div className="file-preview-feedback" role="status">
    <p>{uiText(failed ? 'client.downloads.browser.unavailable' : 'client.downloads.browser.warning')}</p>
    <Button aria-label={uiText('client.downloads.keep')} loading={busy} onClick={keep}>
      {uiText('client.downloads.keep')}
    </Button>
  </div>;
}

/** WebView2 keeps the authenticated response alive only for the owning tab. */
export function browserPdfResource(snapshot: BrowserDownloadSnapshot): BrowserResource {
  const { id, name } = snapshot;
  const target = { browserPdfId: id };
  let confirmed = !snapshot.awaitingConfirmation;
  let saved = false;
  const download: PdfDownload = async (_file, _name, button) => {
    const origin = downloadOrigin({ currentTarget: button });
    const result = await invoke<BrowserDownloadSnapshot>('browser_download_action', { id, action: 'savePdf' });
    await downloadManager.updateBrowser(browserDownloadTask(result));
    saved = true;
    pdfDownloadAdded(origin);
  };
  function Preview({ active }: { active: boolean }) {
    const [ready, setReady] = useState(confirmed);
    if (!ready) return <ConfirmPdf confirm={async () => {
      await invoke('browser_download_action', { id, action: 'resume' });
      confirmed = true;
      setReady(true);
    }} />;
    return <PdfDownloadContext.Provider value={saved ? 'saved' : download}>
      <NativeDownloadPreview target={target} active={active} />
    </PdfDownloadContext.Provider>;
  }
  return { key: id, title: name, url: fileResourceUrl(`/Downloads/${name}`),
    render: ({ active }) => <Preview active={active} />,
    release: () => {
      void invoke('browser_download_action', { id, action: 'remove' })
        .catch(() => console.warn('Could not release temporary PDF'));
    } };
}

export function BrowserPdfPreviews() {
  const navigation = useContext(BrowserNavigationContext);
  const current = useRef(navigation);
  current.current = navigation;
  useEffect(() => {
    if (!isDesktopApp) return;
    let disposed = false;
    const subscription = listen<BrowserDownloadSnapshot>('browser-pdf-preview', ({ payload }) => {
      if (!disposed) current.current?.openResource(browserPdfResource(payload));
    });
    void subscription.catch(() => console.warn('Could not subscribe to PDF previews'));
    return () => {
      disposed = true;
      void subscription.then(stop => stop(), () => undefined);
    };
  }, []);
  return null;
}
