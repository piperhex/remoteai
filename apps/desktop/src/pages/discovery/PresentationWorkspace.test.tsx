// @vitest-environment jsdom
import { act, createRef, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PresentationEditorProps } from '../../../../../shared/file-preview/office/PresentationEditor';
import { setInterfaceLanguage } from '../../../../../shared/localization/interfaceLanguage';
import { PresentationWorkspace, type PresentationHandle }
  from '../../../../../shared/presentation/PresentationWorkspace';

let editor: PresentationEditorProps;
const write = vi.fn();
vi.mock('../../../../../shared/file-preview/office/PresentationEditor', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return { PresentationEditor: forwardRef(function Editor(props: PresentationEditorProps, ref) {
    editor = props;
    useImperativeHandle(ref, () => ({ save: write }));
    return <section data-active={props.active} />;
  }) };
});

const ref = createRef<PresentationHandle>();
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const back = vi.fn();
const save = vi.fn();
const store = vi.fn();
const dirty = vi.fn();
const bytes = new Uint8Array([0x50, 0x4b, 3, 4]);

async function render(props: Partial<ComponentProps<typeof PresentationWorkspace>> = {}) {
  await act(async () => root.render(<PresentationWorkspace ref={ref} active mobile loadFrame={vi.fn()}
    initial={{ name: '未命名演示文稿.pptx', file: null }}
    onBack={back} saveCopy={save} onDirtyChange={dirty} {...props} />));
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

it('protects a new deck across tab changes and hardware back until a discard is confirmed', async () => {
  await render({ onSave: store });
  expect(editor.file).toBeNull();
  expect(editor.name).toBe('未命名演示文稿.pptx');
  expect(editor.saveCopy).toBe(false);
  await act(async () => editor.onDirty?.(true));
  expect(dirty).toHaveBeenLastCalledWith(true, '未命名演示文稿.pptx');
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  await act(async () => ref.current!.back());
  expect(host.querySelector('dialog[open]')).not.toBeNull();
  await render({ active: false, onSave: store });
  expect(host.querySelector('.presentation-page[hidden]')).not.toBeNull();
  expect(host.querySelector('dialog')).toBeNull();
  expect(editor.active).toBe(false);
  await render({ onSave: store });
  expect(editor.active).toBe(true);
  await act(async () => ref.current!.back());
  await click('dialog button:first-child');
  expect(host.querySelector('dialog')).toBeNull();
  expect(back).not.toHaveBeenCalled();
  await act(async () => ref.current!.back());
  await click('dialog .presentation-discard');
  expect(back).toHaveBeenCalledOnce();
  expect(store).not.toHaveBeenCalled();
});

it('changes language while preserving the selected file and pending edits', async () => {
  const file = new File([bytes], '计划.ppt');
  await render({ initial: { name: file.name, file } });
  expect(editor.convertLegacyImport).toBe(false);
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

it('waits for a successful save before allowing a file switch', async () => {
  await render({ onSave: store });
  const next = vi.fn();
  await act(async () => editor.onDirty?.(true));
  write.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => ref.current!.guard(next));
  await click('dialog .presentation-confirm');
  expect(next).not.toHaveBeenCalled();
  expect(dirty).toHaveBeenLastCalledWith(true, '未命名演示文稿.pptx');
  await act(async () => ref.current!.guard(next));
  await click('dialog .presentation-confirm');
  expect(next).toHaveBeenCalledOnce();
});

it('does not leave a retained workspace when an earlier visit finishes saving', async () => {
  await render({ onSave: store });
  await act(async () => editor.onDirty?.(true));
  let finish!: (value: boolean) => void;
  write.mockReturnValueOnce(new Promise<boolean>(resolve => { finish = resolve; }));
  await act(async () => ref.current!.back());
  await click('dialog .presentation-confirm');
  await render({ active: false, onSave: store });
  await render({ active: true, onSave: store });
  await act(async () => finish(true));
  expect(back).not.toHaveBeenCalled();
});

it('exports a copy independently and saves a converted deck with its new extension', async () => {
  const file = new File([bytes], 'slides.ppt');
  await render({ initial: { name: file.name, file }, onSave: store });
  expect(editor.convertLegacyImport).toBe(true);
  await act(async () => editor.onDirty?.(true));
  save.mockResolvedValueOnce(true);
  await act(async () => { await editor.onSaveCopy!(bytes); });
  expect(save).toHaveBeenCalledWith(file.name, bytes);
  expect(store).not.toHaveBeenCalled();
  expect(dirty).toHaveBeenLastCalledWith(true, file.name);
  store.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => { await editor.onSave(bytes); });
  expect(editor.name).toBe(file.name);
  await act(async () => { await editor.onSave(bytes); });
  expect(store).toHaveBeenCalledWith('slides.pptx', bytes);
  expect(editor.name).toBe('slides.pptx');
  expect(editor.file).toBe(file);
});

it('lets the current save finish before leaving a directly opened attachment', async () => {
  const file = new File([bytes], 'brief.pptx');
  const saving = vi.fn();
  await render({ initial: { name: file.name, file }, onSavingChange: saving });
  let complete!: (ok: boolean) => void;
  save.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
  let pending!: Promise<boolean>;
  expect(editor.saveCopy).toBe(true);
  expect(editor.onSaveCopy).toBeUndefined();
  await act(async () => { editor.onSavingChange?.(true); pending = editor.onSave(bytes); });
  expect(saving).toHaveBeenLastCalledWith(true);
  expect(save).toHaveBeenCalledExactlyOnceWith(file.name, bytes);
  expect(dirty).toHaveBeenLastCalledWith(true, file.name);
  await act(async () => ref.current!.back());
  expect(back).not.toHaveBeenCalled();
  await act(async () => { complete(true); await pending; editor.onSavingChange?.(false); });
  expect(saving).toHaveBeenLastCalledWith(false);
  expect(dirty).toHaveBeenLastCalledWith(false, file.name);
  await act(async () => ref.current!.back());
  expect(back).toHaveBeenCalledOnce();
});
