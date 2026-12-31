import { backstagePresentationBytes } from 'ooxml-ui/pptx';
import {
  createPptxViewer, vermilionDarkTheme, vermilionLightTheme, type PptxViewerInstance, type PptxViewerOptions,
} from 'pptx-vanilla-viewer';
import { translationsZhCN } from 'pptx-vanilla-viewer/i18n/zh-CN';
import { translationsJa } from 'pptx-vanilla-viewer/i18n/ja';
import { maxPresentationBytes } from '../../../shared/file-preview/office/format';
import type {
  OpenPresentationFrame, PresentationCommand, PresentationEvent, PresentationSettings,
} from '../../../shared/file-preview/office/presentationProtocol';
import styles from './editor.less';
import { installCompactEditor } from './compact/controls';
import { presentationRenderers } from './embeddedMedia';
import { listenForSlideNavigation } from './slideNavigation';

const limits = {
  maxInputBytes: maxPresentationBytes, maxUncompressedBytes: 128 * 1024 * 1024,
  maxEntries: 4000, maxSlides: 2000, maxShapes: 100_000,
};

const customization: PptxViewerOptions['customization'] = {
  hiddenPanels: ['titleBar', 'quickAccessToolbar'],
  ribbon: { hiddenTabs: ['file', 'record', 'help'], hiddenButtons: ['share', 'broadcast', 'export'] },
  disabledFeatures: ['ai', 'collaboration'],
  hiddenDialogs: ['share', 'broadcast', 'export', 'print', 'options', 'passwordProtection', 'signatures'],
  capabilities: { print: false, share: false, export: false },
};

function appearance({ dark, language, accent, muted, fontScale }: PresentationSettings) {
  const root = document.documentElement;
  root.dataset.officeTheme = dark ? 'dark' : 'light';
  root.lang = language;
  root.style.colorScheme = root.dataset.officeTheme;
  root.style.setProperty('--presentation-muted', muted);
  root.style.setProperty('--presentation-background', dark ? '#222629' : '#eff1f2');
  root.style.setProperty('--app-font-scale', String(fontScale));
  const theme = dark ? vermilionDarkTheme : vermilionLightTheme;
  return { ...theme, colors: { ...theme.colors, primary: accent, ring: accent, mutedForeground: muted } };
}

function observeInput(send: (event: PresentationEvent) => void) {
  document.addEventListener('focusin', preserveTextOverlay);
  window.addEventListener('keydown', event => {
    if (!(event.ctrlKey || event.metaKey) || event.altKey || event.isComposing) return;
    const key = event.key.toLowerCase();
    if (!['s', 'o', 'n', 'p'].includes(key)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (key === 's' && !event.repeat) send({ type: 'save' });
  }, true);
  // Do not allow a dropped file or a hyperlink to replace the host's chosen document.
  window.addEventListener('drop', event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  for (const type of ['click', 'auxclick']) {
    document.addEventListener(type, event => {
      if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault();
    }, true);
  }
}

// The mobile keyboard resizes the stage. The viewer redraws the static shape but keeps its
// inline editor mounted, losing the class that hides the duplicate text below the editor.
function preserveTextOverlay(event: FocusEvent) {
  const editor = event.target;
  if (!(editor instanceof HTMLElement) || !editor.matches('[data-inline-editor]')) return;
  const stage = editor.closest('.pptxv-stage-wrap');
  const marker = 'pptxv-inline-editing-source';
  const original = stage?.querySelector<HTMLElement>('.' + marker);
  const id = original?.dataset.elementId;
  if (!stage || !original || !id) return;
  const selector = '[data-element-id="' + CSS.escape(id) + '"]';
  let shape: Element = original;
  const observer = new MutationObserver(() => {
    if (!editor.isConnected) {
      observer.disconnect();
      return;
    }
    if (shape.isConnected) return;
    const next = stage.querySelector(selector);
    if (next) {
      next.classList.add(marker);
      shape = next;
    }
  });
  observer.observe(stage, { childList: true, subtree: true });
}

async function snapshot(viewer: PptxViewerInstance, port: MessagePort, id: number, inputVersion: () => number) {
  try {
    // Commit any live inline text before taking the editor's revisioned snapshot (including Ctrl+S).
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await Promise.resolve();
    // Inline typing changes the slide revision only on blur. Protect text entered while the writer is busy.
    const before = inputVersion();
    const { content, revision, keepOriginal } = await viewer.getSaveSnapshot();
    if (before !== inputVersion() || revision !== viewer.getSaveRevision()) {
      throw new Error('Presentation changed during serialization');
    }
    if (!content.length || content.length > maxPresentationBytes) throw new Error('Invalid presentation size');
    const copy = new Uint8Array(content);
    const event: PresentationEvent = { type: 'snapshot', id, revision, content: copy, keepOriginal: !!keepOriginal };
    port.postMessage(event, [copy.buffer]);
  } catch {
    port.postMessage({ type: 'snapshotError', id });
  }
}

function commands(viewer: PptxViewerInstance, port: MessagePort, inputVersion: () => number) {
  port.onmessage = ({ data }: MessageEvent<PresentationCommand>) => {
    switch (data.type) {
      case 'settings': {
        // Rebuilding the viewer chrome for a theme or font change would discard the active sheet.
        const localeChanged = document.documentElement.lang !== data.settings.language;
        viewer.setTheme(appearance(data.settings));
        if (localeChanged) viewer.setLocale(data.settings.language);
        break;
      }
      case 'snapshot': void snapshot(viewer, port, data.id, inputVersion); break;
      case 'saved': viewer.acknowledgeSave(data.revision); break;
      case 'undo':
      case 'redo': {
        // The frame retains its active element when the host toolbar gets focus.
        // The viewer skips model updates to a field that is still being edited.
        const active = document.activeElement;
        if (active instanceof HTMLElement && active.closest('.pptxv-mobile-sheet-body .pptxv-inspector')) {
          active.blur();
        }
        viewer[data.type]();
        break;
      }
      case 'previous': viewer.prev(); break;
      case 'next': viewer.next(); break;
    }
  };
  const stopNavigation = listenForSlideNavigation('editor', step => {
    if (step === 1) viewer.next();
    else viewer.prev();
  });
  window.addEventListener('pagehide', () => { stopNavigation(); port.close(); viewer.destroy(); }, { once: true });
}

async function open(input: OpenPresentationFrame, port: MessagePort) {
  const send = (event: PresentationEvent) => port.postMessage(event);
  send({ type: 'opening' });
  const container = document.getElementById('surface')!;
  container.replaceChildren();
  const style = document.createElement('style');
  style.textContent = styles;
  document.head.append(style);
  observeInput(send);
  let loaded = false;
  const changed = () => {
    if (loaded) send({ type: 'changed', undo: viewer.canUndo(), redo: viewer.canRedo() });
  };
  const slides = () => {
    if (loaded) send({ type: 'slides', page: viewer.getCurrentSlide() + 1, count: viewer.getSlideCount() });
  };
  // Text edits reach the slide model on blur. A tab can be closed before that commit.
  let inputVersion = 0;
  container.addEventListener('input', event => {
    if (!(event.target instanceof HTMLElement && event.target.isContentEditable)) return;
    inputVersion++;
    changed();
  }, true);
  const viewer = createPptxViewer(container, {
    fileName: input.name, editable: true, readOnly: false, autosave: false, limits, customization,
    registry: presentationRenderers(),
    initialSlide: Math.max(0, input.slide - 1), inspectorInitiallyOpen: false,
    googleFonts: false, allowExternalContent: false, onHyperlinkClick: () => false,
    defaultLocale: input.settings.language, messages: { 'zh-CN': translationsZhCN, ja: translationsJa },
    theme: appearance(input.settings), onChange: changed, onSlideChange: slides, onSlideCountChange: slides,
    onLoad() {
      loaded = true;
      slides();
      send({ type: 'loaded', undo: viewer.canUndo(), redo: viewer.canRedo() });
    },
    onError() { if (!loaded) send({ type: 'failed' }); },
  });
  installCompactEditor(container, viewer);
  commands(viewer, port, () => inputVersion);
  await viewer.loadFile(input.file ?? await backstagePresentationBytes('blank'));
}

function receive(event: MessageEvent<OpenPresentationFrame>) {
  if (event.source !== parent || event.data?.type !== 'open-presentation' || !event.ports[0]) return;
  window.removeEventListener('message', receive);
  const port = event.ports[0];
  void open(event.data, port).catch(() => port.postMessage({ type: 'failed' }));
}

window.addEventListener('message', receive);
