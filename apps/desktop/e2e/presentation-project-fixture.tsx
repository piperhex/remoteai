import { useState, type ReactNode } from 'react';
import { BrowserNavigationProvider } from '../../../shared/browser/BrowserNavigationProvider';
import { BrowserPage } from '../../../shared/browser/BrowserPage';
import { ChatDetailsWorkspace } from '../../../shared/remote-chat/views/ChatDetailsWorkspace';
import { guiApi } from '../../../shared/conversation/api';
import { ProjectBrowserButton } from '../../../shared/project-browser/views/ProjectBrowserButton';
import type { ProjectBrowserRequest } from '../../../shared/project-browser/protocol';
import { createGuiToolsClient } from '../../../shared/remote-chat/guiTools';
import { LocalProjectBrowser } from '../src/pages/codexGui/LocalProjectBrowser';
import { ChatTools } from '../../web/src/chat/ChatTools';
import { previewBrowserRequest, setPreviewFiles } from './browser-preview-fixture';
import { browserRoot } from './project-browser-fixture';

function request<T>(value: object) {
  return previewBrowserRequest<T>(value as ProjectBrowserRequest);
}
guiApi.request = request;
const client = createGuiToolsClient(request);
Object.assign(window, { setPreviewFiles });

export function presentationTools(mode: string) {
  const props = { connected: true, active: true, cwd: browserRoot };
  if (mode === 'web') return <ChatTools {...props} client={client} />;
  if (mode === 'remote') return <ProjectBrowserButton {...props} client={client.projectBrowser} desktopStyle />;
  return <LocalProjectBrowser {...props} />;
}

export function PhoneWorkspace({ threadId, children }: { threadId: string; children: ReactNode }) {
  const [browser, setBrowser] = useState(false);
  return <BrowserNavigationProvider onOpen={() => setBrowser(true)}>
    <div className="chat-device-session" hidden={browser}>
      <ChatDetailsWorkspace selected={threadId} active={!browser} enabled={false}>{children}</ChatDetailsWorkspace>
    </div>
    {browser && <BrowserPage language="zh" onClose={() => setBrowser(false)} />}
  </BrowserNavigationProvider>;
}
