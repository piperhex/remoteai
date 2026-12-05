import type { ProjectDirectoriesResponse } from '../../../shared/remote-chat/projectDirectories';

export const LONG_PROJECT_NAME = '用于验证手机聊天顶部省略显示的项目名称'.repeat(4);
const ROOT = 'F:/projects';
export const demoFileShortcuts = {
  home: 'C:/Users/Demo', desktop: 'D:/Workspace/Desktop', documents: 'D:/Archive/Documents',
  pictures: 'F:/Albums', videos: 'F:/Media/Movies',
};

export function demoProjectDirectories(input: Record<string, unknown>, deviceId?: string): ProjectDirectoriesResponse {
  const directory = String(input.directory ?? '');
  if (directory === 'D:/AgentHub') return { directory, parent: 'D:/', truncated: false,
    entries: [{ name: 'WorkData', path: 'D:/AgentHub/WorkData', directory: true }] };
  if (directory === '') return { directory, parent: null, entries: [{ name: 'F:', path: 'F:/' }], truncated: false,
    shortcuts: input.includeFiles ? { ...demoFileShortcuts,
      ...(deviceId === 'laptop' && { pictures: undefined, videos: undefined }) } : undefined };
  if (Object.values(demoFileShortcuts).includes(directory)) return {
    directory, parent: directory.slice(0, directory.lastIndexOf('/')), entries: [], truncated: false,
  };
  if (directory === 'F:/') return { directory, parent: '', entries: [{ name: 'projects', path: ROOT }], truncated: false };
  if (directory === ROOT) return { directory, parent: 'F:/', truncated: false, entries: [
    { name: LONG_PROJECT_NAME, path: `${ROOT}/${LONG_PROJECT_NAME}` },
    { name: '不可访问的文件夹', path: `${ROOT}/unavailable` },
  ] };
  if (directory === `${ROOT}/demo`) return { directory, parent: ROOT, entries: [], truncated: false };
  if (directory === `${ROOT}/${LONG_PROJECT_NAME}`) return { directory, parent: ROOT, entries: [], truncated: false };
  throw new Error('Fixture directory unavailable');
}
