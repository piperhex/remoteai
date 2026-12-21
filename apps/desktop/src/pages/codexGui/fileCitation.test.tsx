// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { RichText } from '../../../../../shared/conversation/RichText';
import { ChatMarkdownPreview } from '../../../../../shared/remote-chat/views/ChatMarkdownPreview';
import { ChatMessage } from '../../../../../shared/remote-chat/views/ChatMessage';
import { ChatFileContext } from '../../../../../shared/remote-chat/views/ChatFileLink';
import { normalizeMarkdownSource } from '../../../../../shared/chat/mathMarkdown';

const filename = '月度绩效系数打分表（2025版） -12月.xlsx';
const path = `D:/项目资料/周报/1.绩效/${filename}`;
const citation = `:codex-file-citation{path="${path}" artifact_kind="workbook" purpose="output"}`;
const normalize = (text: string) => normalizeMarkdownSource(text, { fileCitations: true });
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); vi.unstubAllGlobals(); });

it('renders the cited workbook as a file action as soon as the streamed directive is complete', async () => {
  const render = (text: string, streaming = true) => act(async () =>
    root.render(<RichText text={text} streaming={streaming} />));
  const partial = citation.slice(0, -1);
  await render(partial);
  expect(host.textContent).toBe(partial);
  expect(host.querySelector('button')).toBeNull();
  const text = `已生成 **12 月绩效表**。\n\n${citation}\n\n已通过校验。`;
  for (const streaming of [true, false]) {
    await render(text, streaming);
    expect(host.querySelector('strong')?.textContent).toBe('12 月绩效表');
    expect(host.textContent).toBe(`已生成 12 月绩效表。\n${filename}\n已通过校验。`);
    expect(host.querySelector('button')?.getAttribute('aria-label')).toContain(path);
    expect(host.querySelector('a')).toBeNull();
  }
});

it('supports multiple citations, reordered attributes, wrapped metadata and literal filename punctuation', async () => {
  const name = '收支 [汇总] (第 1 版) 50%20 & **成本**.pdf';
  const report = `:codex-file-citation{purpose="output"\n path="C:\\\\报表\\\\${name}" artifact_kind="pdf"}`;
  await act(async () => root.render(<RichText text={`- 附件：${report}、${citation}。`} />));
  const links = host.querySelectorAll('li button');
  expect([...links].map(node => node.textContent)).toEqual([name, filename]);
  expect(links[0].getAttribute('aria-label')).toContain(`C:\\报表\\${name}`);
  expect(host.querySelector('li')?.textContent).toBe(`附件：${name}、${filename}。`);
  expect(host.querySelector('a, strong')).toBeNull();
});

it('keeps adjacent punctuation, encoded file URLs, and literal percent signs in table cells', async () => {
  const name = '说明 [新] #50%20 & 预算.pdf';
  const url = 'file:///D:/docs/' + encodeURIComponent(name);
  const text = `| 成果 | 清单 |\n| --- | --- |\n| 完成!${citation} | :codex-file-citation{path="${url}"} |`;
  await act(async () => root.render(<RichText text={text} />));
  const cells = host.querySelectorAll('td');
  expect(cells[0].textContent).toBe('完成!' + filename);
  expect(cells[0].querySelector('button')?.getAttribute('aria-label')).toContain(path);
  expect(cells[1].querySelector('button')?.getAttribute('aria-label')).toContain('D:/docs/' + name);
  expect(cells[1].textContent).toBe(name);
  expect(host.querySelector('img')).toBeNull();
});

it('uses the portable file control for replies and preserves user input and preview documents', async () => {
  const client = { open: vi.fn(), read: vi.fn(), close: vi.fn() };
  const render = (type: 'userMessage' | 'agentMessage' | 'preview', basePath?: string) => act(async () => root.render(
    <ChatFileContext.Provider value={{ threadId: 'thread', ready: true, client, basePath }}>
      {type === 'preview' ? <ChatMarkdownPreview text={citation} source={false} />
        : <ChatMessage item={{ id: 'message', type, text: citation }} onOpen={vi.fn()} />}
    </ChatFileContext.Provider>));
  await render('agentMessage');
  expect(host.querySelector('.chat-file-link button')?.textContent).toBe(filename);
  await render('userMessage');
  expect(host.querySelector('.chat-user-message')?.textContent).toBe(citation);
  for (const basePath of [undefined, '/docs/file.md']) {
    await render('preview', basePath);
    expect(host.querySelector('.chat-markdown')?.textContent).toBe(citation);
  }
  expect(client.open).not.toHaveBeenCalled();
});

it.each([
  '`' + citation + '`', '```text\n' + citation + '\n```', `> ~~~\n> ${citation}\n> ~~~`,
  `    ${citation}`, `\\${citation}`, citation.slice(0, -1),
  ':codex-file-citation{purpose="output"}', ':codex-file-citation{path="a.md" path="b.md"}',
  ':codex-file-citation{path=""}', ':codex-file-citation{path="/tmp/" invalid}',
  ...['javascript:alert(1)', 'https://example.org/report.pdf', '//server/name', 'file://server/name',
    '/__codex_switch__/api/invoke', 'a\u0000.txt', 'a\nb.txt'].map(value => `:codex-file-citation{path="${value}"}`),
])('does not convert code, incomplete attributes or unsupported paths in %s', text => {
  expect(normalize(text)).toBe(text);
});
