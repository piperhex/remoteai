import React from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { Excalidraw, MainMenu, hashElementsVersion, serializeAsJSON } from '../upstream/packages/excalidraw/index.tsx';

const host = document.getElementById('canvas');
const root = createRoot(host);
const options = {
  canvasActions: { export: false, loadScene: false, saveAsImage: false, saveToActiveFile: false, toggleTheme: false },
};
let initialData;
let previous;
let lastScene;
let editor;

function send(message) {
  if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(message));
  else window.parent.postMessage(message, '*');
}

function change(elements, state, files) {
  if (state.isLoading || state.cursorButton === 'down'
    || state.isResizing || state.selectedElementsAreBeingDragged) return;
  // Viewport, selection, tool and theme changes must not publish a new revision.
  const signature = [hashElementsVersion(elements), state.viewBackgroundColor, Object.keys(files).join()].join(':');
  if (signature === previous) return;
  const first = previous === undefined;
  previous = signature;
  const visible = elements.filter(element => !element.isDeleted);
  if (visible.some(element => element.type === 'image' && !files[element.fileId])) return;
  const scene = serializeAsJSON(visible, state, files, 'local');
  if (!first && lastScene !== scene) send({ type: 'input', scene });
  if (first) {
    if (window.parent !== window) observeViewport(editor);
    send({ type: 'loaded' });
  }
  lastScene = scene;
}

// Observe after Excalidraw has measured its toolbar breakpoints. A window resize fires too early.
function observeViewport(api) {
  let width = host.clientWidth;
  new ResizeObserver(() => {
    const next = host.clientWidth;
    if (!next) return;
    const offset = width ? (next - width) / 2 : 0;
    width = next;
    if (!offset) return api.refresh();
    // Commit the centered viewport before the next resize. Keep the visibility flag until
    // Excalidraw checks this viewport, discarding stale results measured at the old scroll offset.
    const { scrollX, zoom, scrolledOutside } = api.getAppState();
    const appState = { width, scrollX: scrollX + offset / zoom.value, scrolledOutside };
    flushSync(() => api.updateScene({ appState }));
  }).observe(host);
}

function render(settings) {
  if (!initialData) {
    const { elements, files, appState } = JSON.parse(settings.scene);
    initialData = { elements, files, appState: { viewBackgroundColor: appState.viewBackgroundColor },
      scrollToContent: elements.length > 0 };
  }
  host.style.setProperty('--board-accent', settings.accent);
  host.style.setProperty('--board-muted', settings.muted);
  host.setAttribute('aria-label', settings.label);
  document.documentElement.lang = settings.locale;
  root.render(<Excalidraw langCode={settings.locale} theme={settings.dark ? 'dark' : 'light'}
    excalidrawAPI={api => { editor = api; }}
    initialData={initialData} onChange={change} UIOptions={options} aiEnabled={false}
    validateEmbeddable={false} onLinkOpen={(_, event) => event.preventDefault()}>
    <MainMenu>
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.CommandPalette />
      <MainMenu.DefaultItems.Help />
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ClearCanvas />
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  </Excalidraw>);
}

window.receiveBoard = settings => {
  try { render(settings); }
  catch { send({ type: 'failed' }); }
};
window.addEventListener('message', event => {
  if (window.parent !== window && event.source === window.parent && event.data?.type === 'render') {
    window.receiveBoard(event.data);
  }
});
window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    event.stopImmediatePropagation();
    send({ type: 'save' });
  }
}, true);
document.addEventListener('click', event => {
  if (event.target.closest?.('a[href]')) event.preventDefault();
}, true);
send({ type: 'ready' });
