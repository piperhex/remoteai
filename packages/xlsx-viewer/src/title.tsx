import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, Download, Ellipsis, FileSpreadsheet, FolderOpen, Pencil, Plus, Redo2, Save, Trash2, Undo2 }
  from 'lucide-react';
import type { XlsxEditorElement } from '@christophervr/xlsx-react-viewer';
import { FileSidebarButton, type FileSidebarState } from '../../../shared/library/FileSidebarButton';
import { send } from './channel';
import type { EditorPreferences, WorkbookAction, WorkbookInput } from '../../../shared/workbooks/protocol';

interface TitleProps {
  editor: XlsxEditorElement;
  settings: EditorPreferences;
  sidebar?: FileSidebarState;
  preview?: WorkbookInput['preview'];
  name: string;
  menu: false | 'file' | 'more';
  showMenu(open: false | 'file' | 'more'): void;
  run(action: WorkbookAction): void;
}

const files = { create: Plus, import: FolderOpen, save: Save, export: Download,
  rename: Pencil, delete: Trash2, back: ArrowLeft };
const keys = Object.keys(files) as (keyof typeof files)[];

function useToolbar(editor: XlsxEditorElement) {
  const state = () => {
    const { canUndo, canRedo } = editor.getToolbarProps();
    return { canUndo, canRedo, dirty: editor.dirty };
  };
  const [toolbar, setToolbar] = useState(state);
  useLayoutEffect(() => {
    const update = () => {
      const next = state();
      setToolbar(old => old.canRedo === next.canRedo && old.canUndo === next.canUndo && old.dirty === next.dirty
        ? old : next);
    };
    const unsubscribe = editor.subscribeEditorState(update);
    editor.addEventListener('dirty-change', update);
    update();
    return () => { unsubscribe(); editor.removeEventListener('dirty-change', update); };
  }, [editor]);
  return toolbar;
}

/** The surrounding project tab already owns the filename and save button. */
export function ProjectActions({ editor, settings, disabled }: Pick<TitleProps, 'editor' | 'settings'> & {
  disabled: boolean;
}) {
  const { canUndo, canRedo } = useToolbar(editor);
  const ribbon = editor.shadowRoot?.querySelector('.xve-ribbon');
  if (!ribbon) return null;
  const { labels } = settings;
  return createPortal(<div className="project-actions" slot="quick-access">
    <button title={labels.undo} aria-label={labels.undo} disabled={disabled || !canUndo}
      onClick={() => { editor.undo(); editor.focusGrid(); }}><Undo2 /></button>
    <button title={labels.redo} aria-label={labels.redo} disabled={disabled || !canRedo}
      onClick={() => { editor.redo(); editor.focusGrid(); }}><Redo2 /></button>
  </div>, ribbon);
}

export function Title(props: TitleProps) {
  const { settings, name, run, sidebar, preview } = props;
  const { labels } = settings;
  const back = <FileSidebarButton backLabel={labels.back} onBack={() => run('back')}
    sidebar={!settings.mobile && sidebar ? { ...sidebar, toggle: () => send({ type: 'toggleFileSidebar' }) }
      : undefined} />;
  if (!preview) return <EditorTitle {...props}>{back}</EditorTitle>;
  return <header className="title preview">
    {preview === 'recent' ? back : <FileSpreadsheet />}
    <span title={name}>{name}</span>
    <div>
      <small>{labels.preview}</small>
      {preview === 'recent' && <>
        <button title={labels.saveCopy} aria-label={labels.saveCopy} onClick={() => run('saveCopy')}><Save /></button>
        <button title={labels.export} aria-label={labels.export} onClick={() => run('export')}><Download /></button>
      </>}
    </div>
  </header>;
}

function EditorTitle({ editor, settings, name, menu, showMenu, run, children }: TitleProps & {
  children: React.ReactNode;
}) {
  const { canUndo, canRedo, dirty } = useToolbar(editor);
  const { labels } = settings;
  const popup = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => { showMenu(false); editor.focusGrid(); };
    const outside = (event: PointerEvent) => {
      if (event.composedPath().some(node => node instanceof Element && node.matches('[part=file],.more'))) return;
      if (!popup.current?.contains(event.target as Node)) showMenu(false);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
    popup.current?.querySelector('button')?.focus();
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', escape, true);
    };
  }, [menu, showMenu, editor]);
  return <header className="title">
    <div>
      {children}
      <button title={labels.save} aria-label={labels.save} onClick={() => run('save')}><Save /></button>
      <button title={labels.undo} aria-label={labels.undo} disabled={!canUndo}
        onClick={() => { editor.undo(); editor.focusGrid(); }}><Undo2 /></button>
      <button title={labels.redo} aria-label={labels.redo} disabled={!canRedo}
        onClick={() => { editor.redo(); editor.focusGrid(); }}><Redo2 /></button>
    </div>
    <button className="filename" title={labels.rename} onClick={() => run('rename')}>
      <FileSpreadsheet /><span>{name}</span>
    </button>
    <div className="tools">
      <span role="status">{dirty ? labels.saving : labels.saved}</span>
      <button title={labels.export} aria-label={labels.export} onClick={() => run('export')}><Download /></button>
      <button className="more" title={labels.more} aria-label={labels.more} aria-expanded={menu === 'more'}
        onClick={() => showMenu(menu === 'more' ? false : 'more')}><Ellipsis /></button>
    </div>
    {menu && <div className="files" role="group" data-anchor={menu} aria-label={labels.file} ref={popup}>
      {keys.map(key => {
        const Icon = files[key];
        return <button type="button" key={key} data-action={key} onClick={() => run(key)}>
          <Icon />{labels[key]}
        </button>;
      })}
    </div>}
  </header>;
}
