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

const clickFold = () => {
  const row = panel()?.querySelector<HTMLButtonElement>('[data-side="left"] [data-fold] button');
  expect(row).toBeTruthy();
  row!.click();
};
const text = 'import value from "module";\n\nconst value = 2;\nrun(value);\n';

it('coalesces a quick fold click with the preview and never projects it into a replacement file', async () => {
  let finish!: (value: { kind: 'diffContext'; text: string; lines: number }) => void;
  client.workspace = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValue({ kind: 'diffContext', lines: 4 });
  await render('slow.ts', 'one');
  await act(async () => { clickFold(); clickFold(); });
  expect(client.workspace).toHaveBeenCalledTimes(1);
  await render('next.ts', 'two');
  await act(async () => finish({ kind: 'diffContext', lines: 4, text }));
  expect(panel()?.querySelector('.git-diff-name')?.getAttribute('title')).toBe('next.ts');
  expect(panel()?.textContent).not.toContain('import value');
  expect(panel()?.querySelectorAll('[data-fold]')).toHaveLength(2);
  expect(client.workspace).toHaveBeenCalledTimes(2);
});

it('keeps the patch intact on a stale response, then lets the same separator retry', async () => {
  client.workspace = vi.fn().mockResolvedValueOnce({ kind: 'diffContext', lines: 4 })
    .mockResolvedValueOnce({ kind: 'diffContext', lines: 4, text: text.replace('= 2;', '= 3;') })
    .mockResolvedValueOnce({ kind: 'diffContext', lines: 4, text });
  await render('app.ts', 'one');
  await act(async () => clickFold());
  expect(panel()?.querySelector('[role="alert"]')).toBeTruthy();
  expect(panel()?.querySelectorAll('[data-fold]')).toHaveLength(2);
  expect(panel()?.textContent).not.toContain('import value');
  await act(async () => clickFold());
  expect(panel()?.querySelector('[role="alert"]')).toBeNull();
  expect(panel()?.querySelectorAll('[data-fold]')).toHaveLength(0);
  expect(panel()?.textContent).toContain('import value');
  expect(client.workspace).toHaveBeenCalledTimes(3);
});

it('does not fetch more text or advertise a clickable gap for a truncated patch', async () => {
  client.workspace = vi.fn();
  vi.mocked(client.diff).mockResolvedValueOnce({ text: patch, truncated: true });
  await render('truncated.ts', 'one');
  expect(client.workspace).not.toHaveBeenCalled();
  expect(panel()?.querySelector('[data-fold] button')).toBeNull();
});
