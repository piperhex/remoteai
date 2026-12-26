// @vitest-environment jsdom
import { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PresentationEditorProps } from '../../../../../shared/file-preview/office/PresentationEditor';
import { setInterfaceLanguage } from '../../../../../shared/localization/interfaceLanguage';
import { PresentationWorkspace, type PresentationHandle }
  from '../../../../../shared/presentation/PresentationWorkspace';

let editor: PresentationEditorProps;
vi.mock('../../../../../shared/file-preview/office/PresentationEditor', () => ({
  PresentationEditor: (props: PresentationEditorProps) => {
    editor = props;
    return <section data-active={props.active} />;
  },
}));

const ref = createRef<PresentationHandle>();
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const back = vi.fn();
const save = vi.fn();
const editing = vi.fn();
const dirty = vi.fn();
const bytes = new Uint8Array([0x50, 0x4b, 3, 4]);

async function render(props: Partial<ComponentProps<typeof PresentationWorkspace>> = {}) {
  await act(async () => root.render(<PresentationWorkspace ref={ref} active mobile loadFrame={vi.fn()}
    onBack={back} saveCopy={save} onEditingChange={editing} onDirtyChange={dirty} {...props} />));
}

async function click(selector: string) {
  await act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.clearAllMocks();
});

afterEach(async () => {
  await act(async () => root.unmount());
  setInterfaceLanguage('zh');
  host.remove();
  vi.unstubAllGlobals();
});

it('returns to the start page from a new deck and protects edits across tab changes and hardware back', async () => {
  await render();
  await click('.presentation-actions button:last-child');
  expect(editor.file).toBeNull();
  expect(editor.name).toBe('未命名演示文稿.pptx');
  expect(editing).toHaveBeenLastCalledWith(true);
  await act(async () => editor.onDirty?.(true));
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  await act(async () => ref.current!.back());
  expect(host.querySelector('dialog[open]')).not.toBeNull();
  await render({ active: false });
  expect(host.querySelector('.presentation-page[hidden]')).not.toBeNull();
  expect(host.querySelector('dialog')).toBeNull();
  expect(editor.active).toBe(false);
  await render();
  expect(editor.active).toBe(true);
  await act(async () => ref.current!.back());
  await click('dialog button:first-child');
  expect(host.querySelector('dialog')).toBeNull();
  await act(async () => ref.current!.back());
  await click('dialog .presentation-discard');
  expect(editing).toHaveBeenLastCalledWith(false);
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(host.querySelector('.presentation-welcome')).not.toBeNull();
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  expect(back).not.toHaveBeenCalled();
  await act(async () => ref.current!.back());
  expect(back).toHaveBeenCalledOnce();
});

it('changes language while preserving the selected file and pending edits', async () => {
  const file = new File([bytes], '计划.ppt');
  await render({ initial: { name: file.name, file } });
  await act(async () => editor.onDirty?.(true));
  await act(async () => setInterfaceLanguage('en'));
  expect(host.querySelector('.presentation-bar input')?.getAttribute('aria-label')).toBe('File name');
  expect(host.querySelector('[role=status]')?.textContent).toBe('Unsaved');
  expect(editor.file).toBe(file);
  expect(editor.name).toBe(file.name);
  await act(async () => ref.current!.back());
  expect(host.querySelector('dialog h2')?.textContent).toBe('Discard changes?');
  await act(async () => setInterfaceLanguage('zh'));
  expect(host.querySelector('dialog h2')?.textContent).toBe('放弃本次修改？');
  expect(back).not.toHaveBeenCalled();
});

it('keeps the picker available after cancellation or invalid input and accepts the next valid file', async () => {
  const file = new File([bytes], 'slides.ppt');
  const pick = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(new File([], 'empty.pptx'))
    .mockResolvedValueOnce(file);
  await render({ pick });
  await click('.presentation-open');
  expect(host.querySelector('[role=alert]')).toBeNull();
  await click('.presentation-open');
  expect(host.querySelector('[role=alert]')?.textContent).toContain('无法打开演示文稿');
  await click('.presentation-open');
  expect(editor.file).toBe(file);
  expect(editor.name).toBe(file.name);
  expect(editor.saveCopy).toBe(true);
});

it('lets the current save finish before leaving a directly opened attachment', async () => {
  const file = new File([bytes], 'brief.pptx');
  await render({ initial: { name: file.name, file } });
  let complete!: (ok: boolean) => void;
  save.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  let pending!: Promise<boolean>;
  await act(async () => { pending = editor.onSave(bytes); });
  expect(save).toHaveBeenCalledExactlyOnceWith(file.name, bytes);
  expect(dirty).toHaveBeenLastCalledWith(true);
  await act(async () => ref.current!.back());
  expect(back).not.toHaveBeenCalled();
  await act(async () => { complete(true); await pending; });
  expect(dirty).toHaveBeenLastCalledWith(false);
  await act(async () => ref.current!.back());
  expect(back).toHaveBeenCalledOnce();
});
