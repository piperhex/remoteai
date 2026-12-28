// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GitDiff } from '../../../../shared/git/views/GitDiff';
import { createAsyncGitFixture } from '../../../../shared/remote-chat/testing/gitFixture';
import type { GitClient, GitDiff as DiffValue } from '../../../../shared/remote-chat/gitTypes';

let root: Root;
let host: HTMLDivElement;
let client: GitClient;
const patch = 'diff --git a/src/app.ts b/src/app.ts\n--- a/src/app.ts\n+++ b/src/app.ts\n'
  + '@@ -3 +3,2 @@\n-const value = 1;\n+const value = 2;\n+run(value);\n';
const detail = (path: string) => ({ kind: 'diff' as const, path, title: path });
const button = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const panel = () => document.querySelector<HTMLElement>('.git-diff-modal');
function Fixture({ path, version }: { path: string; version?: string }) {
  const [open, setOpen] = useState(true);
  return open && <GitDiff client={client} cwd="/project" detail={detail(path)} version={version}
    enabled onBack={() => setOpen(false)} />;
}
const close = () => act(async () => panel()!.querySelector<HTMLButtonElement>('.ant-modal-close')!.click());
function render(path = 'src/app.ts', version?: string) {
  return act(async () => root.render(<Fixture path={path} version={version} />));
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: false, addListener() {}, removeListener() {} })));
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1200, 800));
  const computedStyle = window.getComputedStyle;
  vi.spyOn(window, 'getComputedStyle').mockImplementation(element => computedStyle(element));
  localStorage.clear();
  client = createAsyncGitFixture();
  client.diff = vi.fn().mockResolvedValue({ text: patch, truncated: false });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.unstubAllGlobals();
});

it('opens a split diff, preserves syntax within word highlights and copies the full patch', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  await render();
  expect(panel()?.textContent).toContain('+2−1');
  expect(panel()?.querySelector('.hljs-keyword')?.textContent).toBe('const');
  expect(panel()?.querySelector('[data-side="right"] .hljs-number mark')?.textContent).toBe('2');
  expect(panel()?.querySelectorAll('.git-diff-pane')).toHaveLength(2);
  expect(panel()?.querySelectorAll('.git-diff-bridge path[data-tone]')).toHaveLength(1);
  await act(async () => button('复制 diff').click());
  expect(writeText).toHaveBeenCalledExactlyOnceWith(patch);
  await act(async () => button('全屏浏览').click());
  expect(panel()?.classList.contains('git-diff-full')).toBe(true);
  await act(async () => button('退出全屏').click());
  expect(panel()?.classList.contains('git-diff-full')).toBe(false);
  await close();
  expect(panel()).toBeNull();
});

it('ignores late diffs after switching files and never reopens a closed review', async () => {
  let finish!: (value: DiffValue) => void;
  vi.mocked(client.diff).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render('slow.ts');
  expect(panel()?.querySelector('.git-diff-loading')).toBeTruthy();
  await render();
  expect(panel()?.querySelector('.git-diff-name')?.getAttribute('title')).toBe('src/app.ts');
  await act(async () => finish({ text: patch.replace('value = 2', 'late'), truncated: false }));
  expect(panel()?.textContent).not.toContain('late');
  vi.mocked(client.diff).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await render('slow-again.ts');
  await close();
  await act(async () => finish({ text: patch, truncated: false }));
  expect(panel()).toBeNull();
});

it('keeps truncation notices and handles files without text changes', async () => {
  vi.mocked(client.diff).mockResolvedValueOnce({ text: patch, truncated: true });
  await render();
  expect(panel()?.textContent).toContain('差异较大，仅显示部分内容。');
  vi.mocked(client.diff).mockResolvedValueOnce({ text: '', truncated: false });
  await render('empty.txt');
  expect(panel()?.textContent).toContain('empty.txt');
  expect(panel()?.textContent).toContain('此文件没有可显示的文本差异。');
});

it('refreshes a changed version in place and stops reading once closed', async () => {
  await render('src/app.ts', 'v1');
  const original = panel();
  vi.mocked(client.diff).mockResolvedValue({ text: patch.replace('value = 2', 'value = 3'), truncated: false });
  await render('src/app.ts', 'v2');
  expect(panel()).toBe(original);
  expect(panel()?.textContent).toContain('value = 3');
  await close();
  await render('src/app.ts', 'v3');
  expect(panel()).toBeNull();
  expect(client.diff).toHaveBeenCalledTimes(2);
});
