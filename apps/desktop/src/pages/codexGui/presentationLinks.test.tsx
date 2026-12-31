// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { projectPresentationPath, usePresentationRequest } from '../../../../../shared/chat/projectPresentation';
import { presentationReferences } from '../../../../../shared/chat/presentationReferences';
import { useWorkspaceLauncher } from '../../../../../shared/chat/workspaceLaunchers';
import { DetailsWorkspace } from '../../../../../shared/conversation/DetailsWorkspace';
import { FileEnvironmentContext, type FileEnvironment } from '../../../../../shared/conversation/fileEnvironment';
import { RichText } from '../../../../../shared/conversation/RichText';
import { filePreviewApi } from '../../../../../shared/file-preview/workspace/api';
import { ChatMarkdown } from '../../../../../shared/remote-chat/views/ChatMarkdown';
import { ChatFileContext } from '../../../../../shared/remote-chat/views/ChatFileLink';

vi.mock('@tauri-apps/api/core', () => ({ isTauri: () => true, invoke: vi.fn() }));

it.each([
  ['C:/project', 'slides.pptx', 'C:/project/slides.pptx'],
  ['C:/project', 'c:/PROJECT/docs/deck.PPT', 'C:/project/docs/deck.PPT'],
  ['C:/project', 'docs\\deck.pptx', 'C:/project/docs/deck.pptx'],
  ['C:\\project\\', 'C:/project/周报.pptx', 'C:\\project\\周报.pptx'],
  ['\\\\?\\C:\\project', './report.pptx', 'C:\\project\\report.pptx'],
  ['C:/', 'C:/report.pptx', 'C:/report.pptx'],
  ['/workspace', './docs/资料.ppt', '/workspace/docs/资料.ppt'],
  ['/', '/report.pptx', '/report.pptx'],
])('resolves in-project presentations from %s and %s', (cwd, path, expected) => {
  expect(projectPresentationPath(cwd, path)).toBe(expected);
});

it.each([
  ['C:/project', 'C:/project-other/name.pptx'], ['C:/project', 'D:/project/name.pptx'],
  ['C:/project', '../outside.pptx'], ['C:/project', './folder/../../outside.ppt'],
  ['C:/project', 'C:outside.pptx'], ['C:/project', 'C:/project/name.pptx:stream.pptx'],
  ['C:/project', '/etc/other.pptx'], ['C:/project', '//server/doc.ppt'],
  ['/workspace', '/Workspace/docs/deck.pptx'], ['/workspace', 'file:///workspace/deck.pptx'],
  ['/workspace', 'https://example.com/name.ppt'], ['/workspace', 'evil.pptx.exe'],
  ['/workspace', '/workspace/docs/report.pptx\n'], ['', './deck.pptx'],
])('keeps out-of-scope and non-presentation references out of the project browser (%s, %s)', (cwd, path) => {
  expect(projectPresentationPath(cwd, path)).toBeUndefined();
});

it('ignores blocked destinations, code snippets and malformed references', () => {
  for (const text of ['//server/report.pptx', 'javascript:deck.pptx', 'https://test.example/file.pptx',
    '/__codex_switch__/secret.pptx', 'file://server/share/deck.pptx', '.pptx', 'foo.pptxml']) {
    expect(presentationReferences(text)).toBeUndefined();
  }
  expect(presentationReferences('await load("slides.pptx")', true)).toBeUndefined();
});

let root: Root;
let host: HTMLDivElement;
const open = vi.fn();
const client = { open: vi.fn(), read: vi.fn(), close: vi.fn() };
const environment: FileEnvironment = {
  remote: true, image: () => null, previews: filePreviewApi, resolveWebsite: async url => url,
  actions: { applications: async () => [], perform: async target => ({ path: target.path, saved: false }) },
};

function Project({ connected }: { connected: boolean }) {
  const [launched, setLaunched] = useState(false);
  useWorkspaceLauncher({ id: 'files', tabId: 'files', enabled: true, cwd: 'C:/project',
    open: () => setLaunched(true) });
  usePresentationRequest('C:/other', launched, () => { throw new Error('Opened an unrelated project'); });
  usePresentationRequest('C:/project', launched && connected, open);
  return null;
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.spyOn(filePreviewApi, 'open').mockResolvedValue(null);
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.restoreAllMocks(); vi.clearAllMocks(); vi.unstubAllGlobals();
});

it.each(['local', 'remote', 'web'])('routes conversation decks into a ready project drawer once in %s', async mode => {
  const text = '演示文稿：项目.pptx、`C:/project/Q1 Draft.ppt` [link.pptx](file:///C:/project/Q2%20Draft.pptx)'
    + ' :codex-file-citation{path="C:/project/回顾.pptx" artifact_kind="presentation" purpose="output"}'
    + ' [external](https://example.test/other.pptx)\n\n~~~\nexample.pptx\n~~~';
  const render = (connected: boolean) => act(async () => root.render(
    <FileEnvironmentContext.Provider value={mode === 'remote' ? environment : null}>
      <ChatFileContext.Provider value={{ client, threadId: null, ready: true }}>
        <DetailsWorkspace active selected="thread">
          <Project connected={connected} />
          {mode === 'local' ? <RichText text={text} /> : <ChatMarkdown text={text} />}
        </DetailsWorkspace>
      </ChatFileContext.Provider>
    </FileEnvironmentContext.Provider>));
  await render(false);
  const buttons = [...host.querySelectorAll<HTMLButtonElement>('p button')];
  expect(buttons.map(button => button.textContent)).toEqual([
    '项目.pptx', 'C:/project/Q1 Draft.ppt', 'link.pptx', '回顾.pptx',
  ]);
  expect(host.querySelector('a')?.href).toBe('https://example.test/other.pptx');
  await act(async () => buttons[0].click());
  expect(open).not.toHaveBeenCalled();
  await render(true);
  expect(open).toHaveBeenCalledOnce();
  for (const button of buttons.slice(1)) await act(async () => button.click());
  await render(true);
  expect(open.mock.calls).toEqual([
    ['C:/project/项目.pptx'], ['C:/project/Q1 Draft.ppt'], ['C:/project/Q2 Draft.pptx'], ['C:/project/回顾.pptx'],
  ]);
  expect(filePreviewApi.open).not.toHaveBeenCalled();
  expect(client.open).not.toHaveBeenCalled();
});
