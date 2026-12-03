(() => {
  if (location.protocol !== 'chrome-extension:' || window !== window.top) return;
  const runtime = globalThis.chrome?.runtime;
  if (!runtime || runtime.id !== location.hostname) return;
  const manifest = runtime.getManifest();
  const page = manifest.options_ui?.page || manifest.options_page;
  if (!page) return;
  const optionsUrl = runtime.getURL(page);
  // WebView2 routes tabs.create and window.open through NewWindowRequested. Its
  // runtime.openOptionsPage has no browser tab UI of its own.
  runtime.openOptionsPage = callback => {
    window.open(optionsUrl, '_blank');
    if (typeof callback === 'function') {
      queueMicrotask(callback);
      return;
    }
    return Promise.resolve();
  };
})();
