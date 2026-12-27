import type { PptxViewerInstance } from 'pptx-vanilla-viewer';
import controlStyles from './compactControls.less';
import { bindNavigation } from './navigation';
import { bindNotes } from './notes';
import { bindObjectPress } from './objectPress';
import { bindPicturePreview } from './picturePreview';

// The viewer exposes the bar, insert picker and notes toolbar as open web components.
// Keep their controls, accessible names, keyboard handlers and command dispatch intact.
function styleControl(host: Element | null) {
  const root = host?.shadowRoot;
  if (!root || root.querySelector('style[data-presentation]')) return;
  const style = document.createElement('style');
  style.dataset.presentation = '';
  style.textContent = controlStyles;
  root.append(style);
}

function updateTrack(range: HTMLInputElement) {
  const min = Number(range.min);
  const span = Number(range.max || 100) - min;
  const progress = span > 0 ? (range.valueAsNumber - min) / span : 0;
  range.style.setProperty('--progress', progress * 100 + '%');
}

function syncComment(field: HTMLTextAreaElement) {
  const action = field.parentElement?.querySelector('button');
  if (action) action.disabled = !field.value.trim();
}

function syncSheet(body: HTMLElement, tracks: MutationObserver) {
  styleControl(body.querySelector('pptx-ui-mobile-insert'));
  tracks.disconnect();
  body.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(range => {
    updateTrack(range);
    const value = range.nextElementSibling;
    if (value) tracks.observe(value, { childList: true });
  });
  body.querySelectorAll<HTMLTextAreaElement>('.pptxv-mobile-comment-add textarea, .pptxv-mobile-comment textarea')
    .forEach(syncComment);
  const current = body.querySelector('.pptxv-mobile-slide-list [aria-current=true]');
  current?.scrollIntoView({ block: 'nearest' });
}

function onInput({ target }: Event) {
  if (target instanceof HTMLInputElement && target.type === 'range') updateTrack(target);
  if (target instanceof HTMLTextAreaElement && target.closest('.pptxv-mobile-comment-add, .pptxv-mobile-comment')) {
    syncComment(target);
  }
}

// Native submission is blocked in this offline frame, even for forms that only edit the slide.
// Run the two local link handlers with normal validation and keep all navigation disabled.
function insertLocalLink(event: MouseEvent) {
  const button = event.composedPath()[0];
  if (!(button instanceof HTMLButtonElement) || button.type !== 'submit' || !button.form) return;
  const form = button.form;
  const root = form.getRootNode();
  const notes = root instanceof ShadowRoot && root.host.matches('pptx-ui-notes-toolbar');
  if (!notes && !form.closest('pptx-ui-mobile-insert office-ui-dialog')) return;
  event.preventDefault();
  if (!form.noValidate && !form.reportValidity()) return;
  form.dispatchEvent(new SubmitEvent('submit', { submitter: button, bubbles: true, cancelable: true }));
}

// The viewer writes the value property and replaces the readout text on reset and undo.
function syncTracks(changes: MutationRecord[]) {
  for (const change of changes) {
    const range = (change.target as Element).previousElementSibling;
    if (range instanceof HTMLInputElement) updateTrack(range);
  }
}

function addCloseButton(header: HTMLElement, backdrop: HTMLButtonElement) {
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'presentation-sheet-close';
  close.setAttribute('aria-label', backdrop.getAttribute('aria-label')!);
  close.addEventListener('pointerdown', event => event.stopPropagation());
  close.addEventListener('click', () => backdrop.click());
  header.append(close);
  return close;
}

function keepInputVisible() {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement)) return;
  if (!field.matches('textarea, [contenteditable=true], input[type=text], input[type=number]')) return;
  if (!field.closest('.pptxv-mobile-sheet-body, .pptxv-notes-body')) return;
  field.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// The soft keyboard may shrink the sheet long after the user focused a field.
function watchLayout(bar: HTMLElement, body: HTMLElement, notes: HTMLElement, dismiss: () => void) {
  const size = new ResizeObserver(entries => {
    if (entries.some(entry => entry.target === bar)) {
      const height = bar.offsetHeight;
      notes.parentElement?.style.setProperty('--presentation-bar-height', height + 'px');
      if (!height) dismiss();
    }
    if (bar.offsetHeight) keepInputVisible();
  });
  size.observe(bar);
  size.observe(body);
  const editor = notes.querySelector('.pptxv-notes-body');
  if (editor) size.observe(editor);
  body.addEventListener('focusin', keepInputVisible);
  notes.addEventListener('focusin', () => { if (bar.offsetHeight) keepInputVisible(); });
  return size;
}

function bindSheets(actions: HTMLElement, bar: HTMLElement, notes: HTMLElement) {
  const body = actions.querySelector<HTMLElement>('.pptxv-mobile-sheet-body')!;
  const header = actions.querySelector<HTMLElement>('.pptxv-mobile-sheet-header')!;
  const backdrop = actions.querySelector<HTMLButtonElement>('.pptxv-mobile-sheet-backdrop')!;
  const dialog = actions.querySelector<HTMLElement>('.pptxv-mobile-sheet-host')!;
  const close = addCloseButton(header, backdrop);
  bindNavigation({ actions, notes, bar, body, dialog, close });
  const unbindNotes = bindNotes(notes);
  actions.addEventListener('mobile-bar-request', event => {
    const { id } = (event as CustomEvent<{ id: string }>).detail;
    // Notes use their own dock below the canvas, outside the viewer's sheet switcher.
    if (id === 'notes') {
      if (!dialog.hidden) backdrop.click();
      return;
    }
    if (notes.dataset.collapsed === 'false') notes.querySelector<HTMLButtonElement>('.pptxv-notes-header')?.click();
    body.scrollTop = 0;
    header.querySelector('svg')?.remove();
    const icon = bar.shadowRoot?.querySelector('[data-mobile-action="' + id + '"] svg');
    if (icon) header.prepend(icon.cloneNode(true));
  }, true);
  body.addEventListener('input', onInput);
  const tracks = new MutationObserver(syncTracks);
  const contents = new MutationObserver(() => syncSheet(body, tracks));
  contents.observe(body, { childList: true });
  const size = watchLayout(bar, body, notes, () => { if (!dialog.hidden) backdrop.click(); });
  return () => { size.disconnect(); contents.disconnect(); tracks.disconnect(); unbindNotes?.(); };
}

export function installCompactEditor(surface: HTMLElement, viewer: PptxViewerInstance) {
  bindPicturePreview(surface, viewer);
  bindObjectPress(surface);
  surface.addEventListener('click', insertLocalLink, true);
  let unbind: (() => void) | undefined;
  let current: HTMLElement | null = null;
  const bind = () => {
    const actions = surface.querySelector<HTMLElement>('.pptxv-mobile-actions');
    if (current === actions) return;
    current = actions;
    unbind?.();
    const bar = actions?.querySelector<HTMLElement>('pptx-ui-mobile-bar');
    const notes = surface.querySelector<HTMLElement>('.pptxv-notes');
    if (!actions || !bar || !notes) return;
    styleControl(bar);
    styleControl(notes.querySelector('pptx-ui-notes-toolbar'));
    unbind = bindSheets(actions, bar, notes);
  };
  // Language changes replace the viewer root. Avoid observing canvas mutations.
  const observer = new MutationObserver(bind);
  observer.observe(surface, { childList: true });
  bind();
  window.addEventListener('pagehide', () => { observer.disconnect(); unbind?.(); }, { once: true });
}
