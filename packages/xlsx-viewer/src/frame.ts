import type { XlsxEditorElement } from '@christophervr/xlsx-react-viewer';
import { loadEditorStrings, normalizeEditorLocale, STRINGS } from 'ooxml-core/xlsx/ui';
import type { EditorPreferences } from '../../../shared/workbooks/protocol';
import { installTouch } from './touch';
import skin from './skin.css?raw';
import tabs from './tabs.css?raw';
import scrollbars from './scrollbars.less';

function style(root: ShadowRoot, text: string) {
  const element = document.createElement('style');
  element.textContent = text;
  root.append(element);
  return element;
}

// These labels are set once, before the host sends its language. The upstream shell refreshes the
// ribbon and status bar but leaves these controls mounted. Never translate sheet names or cell data.
const labelKeys = new WeakMap<Element, string>();
function localizeControls(root: ShadowRoot, language: string) {
  let active = true;
  const selectors = '.xfb, .xfb input, .xfb textarea, .xfb button, .xfb-name-list, .xst-nav button, '
    + '.xst-strip, .xg-cell-field .xg-field-input';
  const controls = [...root.querySelectorAll(selectors)];
  for (const element of controls) {
    const label = element.getAttribute('aria-label');
    if (label && !labelKeys.has(element) && Object.hasOwn(STRINGS.en, label)) labelKeys.set(element, label);
  }
  void loadEditorStrings(normalizeEditorLocale(language)).then(strings => {
    if (!active) return;
    for (const element of controls) {
      const key = labelKeys.get(element);
      if (!key || !strings[key]) continue;
      if (element.matches('.xfb-expand[aria-expanded=true]')) continue;
      element.setAttribute('aria-label', strings[key]);
      if (element.hasAttribute('title')) element.setAttribute('title', strings[key]);
    }
  });
  return () => { active = false; };
}

function explainFunctions(root: ShadowRoot, functions: Record<string, string>) {
  const update = () => {
    for (const popup of root.querySelectorAll('.xg-assist:not([hidden])')) {
      const item = popup.querySelector<HTMLElement>('[aria-selected="true"][data-name]');
      const description = popup.querySelector('.xg-assist-desc');
      const text = item && functions[item.dataset.name ?? ''];
      if (description && text && description.textContent !== text) description.textContent = text;
    }
  };
  const observer = new MutationObserver(update);
  for (const popup of root.querySelectorAll('.xg-assist')) {
    observer.observe(popup, { childList: true, subtree: true });
  }
  update();
  return () => observer.disconnect();
}

export function applyChrome(editor: XlsxEditorElement, settings: EditorPreferences, fileMenu: () => void) {
  const root = editor.shadowRoot!;
  const ribbon = root.querySelector<HTMLElement>('.xve-ribbon')!;
  const toolbar = ribbon.shadowRoot!;
  const sheet = style(root, skin + scrollbars);
  const strip = style(toolbar, tabs);
  document.documentElement.lang = settings.locale;
  document.documentElement.style.setProperty('--scale', String(settings.scale));
  document.documentElement.classList.toggle('phone', settings.mobile);
  document.documentElement.classList.toggle('night', settings.dark);
  editor.toggleAttribute('phone', settings.mobile);
  editor.style.setProperty('--book-scale', String(settings.scale));
  ribbon.setAttribute('file-label', settings.labels.file);
  const showMenu = (event: Event) => {
    event.stopImmediatePropagation();
    fileMenu();
  };
  ribbon.addEventListener('office-ribbon-file', showMenu, true);
  const stopHints = explainFunctions(root, settings.functions);
  const stopLabels = localizeControls(root, settings.locale);
  const stopTouch = installTouch(root);
  return () => {
    ribbon.removeEventListener('office-ribbon-file', showMenu, true);
    stopHints();
    stopLabels();
    stopTouch();
    sheet.remove();
    strip.remove();
  };
}

export function fitRibbon(editor: XlsxEditorElement, mobile: boolean) {
  // Native tab selection temporarily opens a collapsed ribbon and closes it on grid interaction.
  const ribbon = editor.shadowRoot?.querySelector('.xve-ribbon');
  if (ribbon) ribbon.toggleAttribute('collapsed', mobile);
}
