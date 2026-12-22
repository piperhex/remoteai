// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BrowserMarkdown } from '../../../../../../shared/file-preview/BrowserMarkdown';
import { PreviewMarkdown } from '../../../../../../shared/file-preview/workspace/PreviewMarkdown';

const report = '| Task | Notes |\n| --- | --- |\n| Verify selection | [Read details](details.md) |';
const path = 'C:/reports/weekly.md';
const load = vi.fn();
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  window.getSelection()?.removeAllRanges();
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

function selectText(selector: string, text: string) {
  const node = host.querySelector(selector)!.firstChild!;
  const start = node.textContent!.indexOf(text);
  const range = document.createRange();
  range.setStart(node, start);
  range.setEnd(node, start + text.length);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  expect(selection.toString()).toBe(text);
  return selection;
}

it.each(['workspace', 'project'])('keeps selections inside a %s Markdown table when the host refreshes', async view => {
  const render = () => act(async () => root.render(view === 'workspace'
    ? <PreviewMarkdown text={report} path={path} url="http://localhost/weekly.md" />
    : <BrowserMarkdown text={report} path={path} load={load} openFile={vi.fn()} />));
  await render();
  const cell = selectText('td', 'selection');
  await render();
  expect(cell.toString()).toBe('selection');

  const link = selectText('td button', 'details');
  await render();
  expect(link.toString()).toBe('details');
});

it('uses the latest file handler and resolves links against the current document', async () => {
  const previous = vi.fn();
  const current = vi.fn();
  const render = (file: string, openFile: (value: string) => void) => act(async () => root.render(
    <BrowserMarkdown text={report} path={file} load={load} openFile={openFile} />,
  ));
  const follow = () => act(async () => host.querySelector<HTMLButtonElement>('td button')!.click());
  await render(path, previous);
  await render(path, current);
  await follow();
  expect(previous).not.toHaveBeenCalled();
  expect(current).toHaveBeenLastCalledWith('C:/reports/details.md');
  await render('C:/archive/weekly.md', current);
  await follow();
  expect(current).toHaveBeenLastCalledWith('C:/archive/details.md');
});
