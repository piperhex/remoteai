import { useState } from 'react';
import { ChatComposer } from '../../../shared/remote-chat/views/ChatComposer';
import { ChatConnectionAction } from '../../../shared/remote-chat/views/ChatConnectionAction';
import { SkillInput } from '../src/pages/codexGui/SkillInput';
import { MessageEditContext } from '../src/pages/codexGui/messageEditContext';
import { guiApi } from '../../../shared/conversation/api';
import type { ComposerText, Request } from '../../../shared/conversation/types';
import { testModels } from '../../../shared/conversation/testing/models';
import { loadSurfaceSkills, surfaceSkills } from './chat-surface-theme-fixture';

const noop = () => {};
const files = {
  directory: '/project', parent: null, truncated: false,
  entries: ['docs', 'README.md', 'src', 'scripts', 'tests', 'package.json', 'tsconfig.json'].map(name => ({
    name, path: `/project/${name}`, relativePath: name, directory: !name.includes('.'),
  })),
};
const conversations = {
  nextCursor: null,
  data: ['首页设计方案', '检查界面布局', '优化搜索结果', '登录流程', '更新项目文档', '新增快捷键', '修复导航'].map(
    (name, index) => ({ id: `thread-${index}`, name, cwd: '/project', preview: '', updatedAt: 100 - index,
      status: { type: index === 0 ? 'active' : 'idle' } })),
};
guiApi.request = async <T,>(request: Request): Promise<T> => {
  if (request.operation === 'projectFiles') return files as T;
  if (request.operation === 'list') return conversations as T;
  throw new Error(`Unexpected theme fixture request: ${request.operation}`);
};
const suggestion = new URLSearchParams(location.search).get('suggestion') ?? '';
const suggestions = suggestion ? {
  enabled: true,
  target: { threadId: 'theme-test', sourceTurnId: 'previous', model: 'gpt-test', effort: 'high' as const },
  request: async () => ({ suggestion }),
} : undefined;

export function RemoteSurfaceComposer({ chooseDevice }: { chooseDevice: () => void }) {
  return <ChatComposer models={testModels} suggestions={suggestions}
    selection={{ model: 'gpt-test', effort: 'high', access: 'workspace-write' }}
    threadId="theme-test" active ready sending={false} running={false} settingsBusy={false} settingsError=""
    compacting={false} compactReason="请等待当前任务结束" goalBusy={false} cwd="/project"
    updateSettings={async () => {}} refreshModels={async () => {}} interrupt={async () => {}}
    compact={async () => true}
    goals={{ load: async () => {}, clear: async () => true }}
    contextSettings={{ read: async () => ({ capacity: null }), write: async (_id, value) => value }}
    catalog={{ skills: surfaceSkills, loaded: true, loading: false, error: '', refresh: noop }}
    loadFiles={async () => files}
    loadCatalog={async () => ({ ...await loadSurfaceSkills(), plugins: [] })}
    loadConversations={async () => conversations}
    readUsage={async () => ({ totalTokens: 0, estimatedCostUsd: 0, primaryRemainingPercent: null,
      primaryRemainingAggregated: false, providerEstimatedCost: null })}
    readConversationMetrics={async () => ({ totalOutputTokens: 0, totalOutputTimeMs: 0, outputRequestCount: 0 })}
    connectionInfo={<ChatConnectionAction className="chat-connection-name" label="选择电脑" onClick={chooseDevice}>
      Office PC</ChatConnectionAction>}
    connection={{ deviceName: 'Office PC', chooseDevice, client: {
      read: async () => ({ running: true, choices: [], selection: { kind: 'none' } }),
      select: async selection => selection, subscribe: () => noop,
    } }} send={async () => true} />;
}

export function LocalSurfaceComposer() {
  const [draft, setDraft] = useState<ComposerText>({ text: '', mentions: [] });
  return <MessageEditContext.Provider value={{ cwd: '/project', active: true, loadSkills: loadSurfaceSkills }}>
    <SkillInput value={draft} draftKey="theme-test" cwd="/project" active connected disabled={false}
      placeholder="输入消息" suggestion={suggestion} onChange={setDraft} onPaste={noop} onSend={noop}
      onFile={noop} onConversation={noop}
      compact={{ enabled: false, description: '请等待当前任务结束', percent: null, run: noop }}
      goal={{ enabled: true, run: noop }} />
  </MessageEditContext.Provider>;
}
