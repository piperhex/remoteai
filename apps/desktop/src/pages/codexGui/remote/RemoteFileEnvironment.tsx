import { useEffect, useMemo, type ReactNode } from 'react';
import type { ChatController } from '../../../../../../shared/remote-chat/client/controller';
import { remoteFileActions } from '../../../../../../shared/remote-chat/remoteFileActions';
import { ChatImage } from '../../../../../../shared/remote-chat/views/ChatImage';
import { FileEnvironmentContext, type FileEnvironment } from '../../../../../../shared/conversation/fileEnvironment';
import { FileThreadContext } from '../../../../../../shared/conversation/fileApi';
import { RemoteFileAccess } from './fileAccess';
import { projectDocuments } from '../../../../../../shared/remote-chat/client/projectDocuments';
import { PROJECT_PREFIX } from '../../../../../../shared/remote-chat/projectComputer';
import { isHostedWebApp } from '../../../../../../shared/platform/localBackend';
import { remoteWorkbookSource } from '../../../../../../shared/workbooks/recent';

export function RemoteFileEnvironment({ controller, ready, threadId, deviceId, children, cwd = '' }: {
  cwd?: string;
  deviceId: string;
  controller: ChatController; ready: boolean; threadId: string | null; children: ReactNode;
}) {
  const scope = useMemo(() => {
    // Lazily instantiate so React StrictMode's cleanup/setup cycle cannot reuse a disposed transport.
    let access: RemoteFileAccess | undefined;
    const documents = cwd.startsWith(PROJECT_PREFIX)
      ? projectDocuments(cwd, controller.projectClients.forWorkspace(cwd).tools) : undefined;
    const requireReady = () => {
      if (!controller.snapshot().ready) throw new Error('请连接远程电脑后重试。');
    };
    const current = () => {
      requireReady();
      return access ??= new RemoteFileAccess(documents?.files ?? controller.guiTools.files);
    };
    const environment: FileEnvironment = {
      remote: true,
      previews: { open: async target => {
        if (isHostedWebApp) return null;
        const data = await current().open(target);
        return data && { ...data, remote: true, sourceId: remoteWorkbookSource(data.path, target.threadId,
          documents?.deviceId ?? deviceId) };
      }, close: id => access?.close(id) ?? Promise.resolve() },
      resolveWebsite: url => {
        if (isHostedWebApp) return Promise.reject(new Error('client.conversation.couldNotOpenTheLinkPleaseTryAgainShortly'));
        return current().resolveWebsite(url);
      },
      image: props => <ChatImage source={props.src} description={props.alt} compact={props.compact} />,
      actions: remoteFileActions(controller, documents),
    };
    return { environment, dispose: () => { access?.dispose(); access = undefined; } };
  }, [controller, ready, deviceId, cwd]);
  useEffect(() => scope.dispose, [scope]);
  return <FileEnvironmentContext.Provider value={scope.environment}>
    <FileThreadContext.Provider value={threadId}>{children}</FileThreadContext.Provider>
  </FileEnvironmentContext.Provider>;
}
