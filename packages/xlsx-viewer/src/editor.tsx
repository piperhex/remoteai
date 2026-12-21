import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SpreadsheetEditor, type XlsxEditorElement, type FileCommandDetail } from '@christophervr/xlsx-react-viewer';
import type { FileSidebarState } from '../../../shared/library/FileSidebarButton';
import type { EditorPreferences, WorkbookAction, WorkbookInput } from '../../../shared/workbooks/protocol';
import { WorkbookSession } from './session';
import { connect, send, type FrameCommand } from './channel';
import { applyChrome, fitRibbon } from './frame';
import { Title } from './title';
import css from './editor.css?raw';
import scrollbars from './scrollbars.less';

const light = { primary: '#217346', primaryInk: '#217346', selectionBorder: '#158044', headerBg: '#e7e7e7' };
const dark = { ...light, primaryInk: '#77dba4', headerBg: '#2b3645', selectionBorder: '#19a563' };
const customization = {
  capabilities: { share: false, print: false, settings: false },
  ribbon: { hiddenTabs: ['help'] as const },
};
const previewOptions = { ...customization, capabilities: { ...customization.capabilities, edit: false } };
const actions: Partial<Record<FileCommandDetail['command'], WorkbookAction>> = {
  new: 'create', open: 'import', close: 'back', save: 'save', saveAs: 'export', export: 'export',
};

function Editor() {
  const [editor, setEditor] = useState<XlsxEditorElement>();
  const [sidebar, setSidebar] = useState<FileSidebarState>();
  const [settings, configure] = useState<EditorPreferences>();
  const [name, rename] = useState('');
  const [preview, setPreview] = useState<WorkbookInput['preview']>();
  const [menu, showMenu] = useState<false | 'file' | 'more'>(false);
  const [loading, setLoading] = useState(true);
  const session = useRef<WorkbookSession>();
  const run = useCallback((action: WorkbookAction) => {
    showMenu(false);
    if (session.current) send({ type: 'action', key: session.current.key, action });
  }, []);
  const fileMenu = useCallback(() => showMenu(value => value === 'file' ? false : 'file'), []);

  useLayoutEffect(() => {
    if (!editor) return;
    function receive(message: FrameCommand) {
      if (message.type === 'fileSidebar') return setSidebar(message.sidebar);
      if (message.type === 'settings') return configure(message.settings);
      if (message.type === 'close') {
        session.current?.destroy();
        session.current = undefined;
        editor!.workbook = null;
        setPreview(undefined);
        rename('');
        setLoading(true);
        showMenu(false);
        return;
      }
      if (message.type !== 'open') {
        if (message.type === 'rename' && session.current?.key === message.key) rename(message.name);
        return session.current?.receive(message);
      }
      setLoading(true);
      showMenu(false);
      session.current?.destroy();
      const current = new WorkbookSession(editor!, message.key, send);
      session.current = current;
      setPreview(message.preview);
      rename(message.name);
      void current.open(message).then(() => {
        if (session.current !== current) return;
        setLoading(false);
        if (!message.preview) requestAnimationFrame(() => editor?.focusGrid());
      }).catch(() => send({ type: 'failed', key: message.key, reason: 'importFailed' }));
    }
    const disconnect = connect(receive);
    return () => { disconnect(); session.current?.destroy(); };
  }, [editor]);

  useLayoutEffect(() => {
    if (editor && settings) return applyChrome(editor, settings, fileMenu);
  }, [editor, settings, fileMenu]);

  useLayoutEffect(() => {
    if (editor && settings) fitRibbon(editor, settings.mobile);
  }, [editor, settings?.mobile, preview]);

  useLayoutEffect(() => {
    editor?.toggleAttribute('preview', !!preview);
  }, [editor, preview]);

  return <>
    {editor && settings && <Title {...{ editor, settings, menu, showMenu, run, name, sidebar, preview }} />}
    <main className={loading ? 'opening' : ''}>
      <SpreadsheetEditor className="book" onReady={setEditor} locale={settings?.locale}
        theme={settings?.dark ? 'dark' : 'light'} themeColors={settings?.dark ? dark : light}
        googleFonts={false} readOnly={!!preview} customization={preview ? previewOptions : customization}
        onFileCommand={event => {
          event.preventDefault();
          if (preview) return;
          const action = actions[event.detail.command];
          if (action) run(action);
        }} />
    </main>
    {loading && settings && <div className="loading" role="status">{settings.labels.opening}</div>}
  </>;
}

const style = document.createElement('style');
style.textContent = css + scrollbars;
document.head.append(style);
createRoot(document.getElementById('editor')!).render(<Editor />);
