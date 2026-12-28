import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { message } from 'antd';
import { BrowserNavigationContext } from '../../../../shared/browser/BrowserNavigationProvider';
import { BrowserSystemSettingsContext } from '../../../../shared/browser/BrowserSettings';
import { browserFileAddress } from '../../../../shared/file-preview/resourceAddress';
import { LibraryFileContext, type LibraryFileRequest } from '../../../../shared/library/useOpenLibraryFile';
import { isDesktopApp } from '../../../../shared/platform/localBackend';
import { pageUrl } from '../../../../shared/provider-market/pageLink';
import type { Translate } from '../i18n';
import { DefaultBrowserAction } from './DefaultBrowserAction';
import { desktopOpenHost, subscribeToOpens, type DesktopOpenHost } from './transport';

type Destination = LibraryFileRequest['page'] | 'browser';
interface Props {
  host?: DesktopOpenHost;
  page: string;
  select(page: Destination): void;
  ready: boolean;
  t: Translate;
  children: ReactNode;
}

const editorReadyTimeout = 60_000;
const noticeStyle = { maxWidth: 400, marginInline: 'auto' };

function documentPage(name: string): LibraryFileRequest['page'] {
  if (/\.md$/i.test(name)) return 'notes';
  if (/\.(?:r|x)mind$/i.test(name)) return 'mind-map';
  if (/\.xlsx$/i.test(name)) return 'workbooks';
  throw new Error('Unsupported document');
}

function openDocument(file: File, signal: AbortSignal, show: (request: LibraryFileRequest) => void) {
  const page = documentPage(file.name);
  return new Promise<boolean>((resolve, reject) => {
    let claimed = false;
    const claim = () => {
      if (claimed) return false;
      claimed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      return true;
    };
    const cancel = () => { if (claim()) resolve(false); };
    const timer = setTimeout(() => { if (claim()) reject(new Error('Editor unavailable')); }, editorReadyTimeout);
    signal.addEventListener('abort', cancel, { once: true });
    show({
      page, cancel,
      accept(importFile) {
        if (claim()) void importFile(file).then(resolve, reject);
      },
    });
  });
}

/** Keep the browser on this computer, even when the selected AgentHub workspace is remote. */
export function DesktopOpenProvider({ host = isDesktopApp ? desktopOpenHost : undefined, page, ready,
  select, t, children }: Props) {
  const navigation = useContext(BrowserNavigationContext);
  const [request, setRequest] = useState<LibraryFileRequest>();
  const [notice, messages] = message.useMessage();
  const state = useRef({ navigation, select, t, notice });
  state.current = { navigation, select, t, notice };
  const settings = useCallback((dismiss: () => void) =>
    host && <DefaultBrowserAction host={host} t={t} dismiss={dismiss} />, [host, t]);
  useEffect(() => {
    if (request && page !== request.page) request.cancel();
  }, [request, page]);
  useEffect(() => {
    if (!host) return;
    return subscribeToOpens(host, async (target, signal) => {
      const { navigation, select } = state.current;
      if (!navigation) throw new Error('Missing browser');
      if (target.kind === 'website') {
        if (!pageUrl(target.url)) throw new Error('Invalid link');
        return navigation.openWebsite(target.url, { resolved: true });
      }
      if (target.kind === 'html' || target.kind === 'pdf') {
        const address = browserFileAddress(target.url);
        if (!address) throw new Error('Invalid page');
        navigation.browser.onOpenFile(navigation.browser.onNewTab(), address);
        return select('browser');
      }
      const bytes = await host.read(target.id);
      if (signal.aborted) return;
      try {
        const opened = await openDocument(new File([bytes], target.name), signal, next => {
          setRequest(next);
          select(next.page);
        });
        if (opened && !signal.aborted) void state.current.notice.info({
          key: 'desktopOpen.copy', content: state.current.t('desktopOpen.copy'), style: noticeStyle,
        });
      } finally {
        if (!signal.aborted) setRequest(undefined);
      }
    }, error => {
      const key = error === 'tooLarge' ? 'desktopOpen.tooLarge' : 'desktopOpen.failed';
      void state.current.notice.error({ key, content: state.current.t(key), style: noticeStyle });
    });
  }, [host]);
  return <BrowserSystemSettingsContext.Provider value={host ? settings : null}>
    {/* Defer imports until the active account is known, without losing a launch during a sign-in. */}
    <LibraryFileContext.Provider value={ready ? request : undefined}>{messages}{children}</LibraryFileContext.Provider>
  </BrowserSystemSettingsContext.Provider>;
}
