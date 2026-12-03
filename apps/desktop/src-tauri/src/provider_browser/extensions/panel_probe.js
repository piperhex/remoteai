function probe(text) {
  if (!globalThis.__panelIpcProbeStarted) {
    globalThis.__panelIpcProbeStarted = true;
    const bridge = globalThis.__TAURI_INTERNALS__;
    if (!bridge) globalThis.__panelIpcAllowed = false;
    else {
      const request = { threadId: 'panel-isolation', command: { action: 'extensions', request: { action: 'preferences' } } };
      bridge.invoke('codex_gui_browser', { request }).then(
        () => { globalThis.__panelIpcAllowed = true; }, () => { globalThis.__panelIpcAllowed = false; });
    }
  }
  const control = text && [...document.querySelectorAll('*')].find(element =>
    !element.children.length && element.textContent.trim() === text && element.getBoundingClientRect().height > 0);
  const bounds = control?.getBoundingClientRect?.();
  return JSON.stringify({
    url: location.href, text: document.body.innerText, value: document.querySelector('textarea')?.value,
    point: bounds ? { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 } : undefined,
    width: innerWidth, height: innerHeight, extension: globalThis.chrome?.runtime?.id, ipc: globalThis.__panelIpcAllowed,
  });
}
