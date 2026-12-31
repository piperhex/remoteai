const inlineCommands = { bold: 'bold', italic: 'italic', underline: 'underline', strike: 'strikeThrough' };

// New text may sit directly under the editor until its first paragraph command. When the viewer
// rebuilds those runs, remember text positions without counting the generated list markers.
function rememberSelection(editor: HTMLElement) {
  const selection = document.getSelection();
  if (!selection?.anchorNode || !selection.focusNode) return;
  if (!editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return;
  const offsetAt = (node: Node, offset: number) => {
    const range = document.createRange();
    range.setStart(editor, 0);
    range.setEnd(node, offset);
    const fragment = range.cloneContents();
    fragment.querySelectorAll('[data-notes-marker]').forEach(marker => marker.remove());
    return fragment.textContent!.length;
  };
  const anchor = offsetAt(selection.anchorNode, selection.anchorOffset);
  const focus = offsetAt(selection.focusNode, selection.focusOffset);
  const point = (offset: number): [Node, number] | undefined => {
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.parentElement?.closest('[data-notes-marker]')) continue;
      const length = node.textContent!.length;
      if (offset <= length) return [node, offset];
      offset -= length;
    }
  };
  return () => {
    if (document.activeElement !== editor || !selection.anchorNode || !selection.focusNode) return;
    if (!editor.contains(selection.anchorNode) || !editor.contains(selection.focusNode)) return;
    if (offsetAt(selection.anchorNode, selection.anchorOffset) === anchor
      && offsetAt(selection.focusNode, selection.focusOffset) === focus) return;
    const from = point(anchor);
    const to = point(focus);
    if (from && to) selection.setBaseAndExtent(...from, ...to);
  };
}

// The toolbar issues editing commands but doesn't expose the current text or paragraph style.
export function bindNotes(notes: HTMLElement) {
  const editor = notes.querySelector<HTMLElement>('.pptxv-notes-rich-editor');
  const root = notes.querySelector('pptx-ui-notes-toolbar')?.shadowRoot;
  if (!editor || !root) return;
  const buttons = root.querySelectorAll<HTMLButtonElement>('.group button[data-notes-control]');
  const sync = () => {
    if (document.activeElement !== editor) return;
    const node = document.getSelection()?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    const line = element === editor ? editor.firstElementChild : element?.closest('[data-para]');
    const list = line?.getAttribute('data-bullet-type');
    for (const button of buttons) {
      const id = button.dataset.notesControl!;
      if (id === 'bullet' || id === 'numbered') {
        button.setAttribute('aria-pressed', String(list === id));
      } else if (Object.hasOwn(inlineCommands, id)) {
        const command = inlineCommands[id as keyof typeof inlineCommands];
        button.setAttribute('aria-pressed', String(document.queryCommandState(command)));
      }
    }
  };
  let restore: (() => void) | undefined;
  notes.addEventListener('notes-request', event => {
    const { kind } = (event as CustomEvent<{ kind: string }>).detail;
    restore = kind === 'paragraph' ? rememberSelection(editor) : undefined;
  }, true);
  notes.addEventListener('notes-request', () => {
    restore?.();
    restore = undefined;
    sync();
  });
  editor.addEventListener('focus', sync);
  document.addEventListener('selectionchange', sync);
  return () => document.removeEventListener('selectionchange', sync);
}
