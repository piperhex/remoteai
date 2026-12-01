import { useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ConfigProvider, theme } from 'antd';
import { invoke, isTauri } from '@tauri-apps/api/core';
import { BrowserPage } from '../../../shared/browser/BrowserPage';
import { BrowserNavigationProvider } from '../../../shared/browser/BrowserNavigationProvider';
import { BrowserClientContext } from '../../../shared/file-preview/workspace/browserClient';
import { ImageAnnotationsProvider, useComposerImageAnnotations } from '../../../shared/chat/ImageAnnotations';
import { DetailsWorkspace } from '../../../shared/conversation/DetailsWorkspace';
import type { BrowserClient, BrowserEvent, BrowserReply } from '../../../shared/browser/automation';
import { setGuiLanguage } from '../../../shared/localization/uiText';
import { ApplicationTypography } from '../../../shared/appearance/ApplicationTypography';
import '../src/styles.css';
import 'antd/dist/reset.css';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') ?? 'local';
const destination = params.get('entry') === 'standalone' ? 'standalone' : 'agentHub';
const dark = params.has('dark');
const threadId = `annotation-${mode}-${destination}`;
setGuiLanguage('zh');
document.documentElement.dataset.theme = dark ? 'dark' : 'light';
const listeners = new Set<(event: BrowserEvent) => void>();
const client: BrowserClient = {
  native: isTauri(), subscribe: async callback => { listeners.add(callback); return () => { listeners.delete(callback); }; },
  request: async request => {
    if (isTauri()) return invoke<BrowserReply>('codex_gui_browser', { request });
    const response = await fetch('http://127.0.0.1:1599/', { method: 'POST', body: JSON.stringify(request) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  },
};

function Draft() {
  const input = useRef<HTMLTextAreaElement>(null);
  const [images, setImages] = useState<string[]>([]);
  useComposerImageAnnotations({ scope: threadId, enabled: true, mode: mode === 'local' ? 'direct' : 'relay',
    add: image => setImages(current => [...current, image]), focus: () => input.current?.focus() });
  const open = async () => {
    const result = await client.request({ threadId, command: { action: 'open', url: 'https://www.baidu.com/',
      requestId: `${threadId}-baidu`, destination } });
    if (!result.tab) throw new Error('Browser tab missing');
    listeners.forEach(listener => listener({ type: 'opened', tab: result.tab! }));
  };
  return <section style={{ padding: 24 }}>
    <h2>网页标注验证 · {mode} · {destination}</h2>
    <button onClick={() => { void open(); }}>打开百度</button>
    <p><textarea ref={input} aria-label="消息" defaultValue="请查看我圈出的内容" style={{ width: 300 }} /></p>
    <div aria-label="图片附件">{images.map((src, index) =>
      <img key={index} src={src} alt={`标注 ${index + 1}`} style={{ maxWidth: 300, maxHeight: 200 }} />)}</div>
  </section>;
}

function Harness() {
  const [browser, setBrowser] = useState(false);
  return <ConfigProvider theme={{ algorithm: [dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
    ...(mode === 'web' ? [] : [theme.compactAlgorithm])], token: { colorPrimary: '#28837f' } }}>
    <ApplicationTypography><BrowserClientContext.Provider value={client}>
      <BrowserNavigationProvider onOpen={() => setBrowser(true)}>
        <ImageAnnotationsProvider shareWithParent>
          <div hidden={browser} style={{ height: '100vh' }}>
            <DetailsWorkspace selected={threadId} active><Draft /></DetailsWorkspace>
          </div>
        </ImageAnnotationsProvider>
        {browser && <BrowserPage language="zh" onReferenced={() => setBrowser(false)} />}
      </BrowserNavigationProvider>
    </BrowserClientContext.Provider></ApplicationTypography>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Harness />);
