// Modified clicks open a managed tab even when the child WebView does not implement browser chrome.
// Leave ordinary target links to the engine so it preserves rel, referrer policy and the opener.
document.addEventListener('click', (event) => {
  if (event.defaultPrevented || event.button !== 0 || event.altKey) return;
  const link = event.composedPath().find((node) => node instanceof HTMLAnchorElement);
  if (!link?.href || !(event.ctrlKey || event.metaKey || event.shiftKey)) return;
  const url = new URL(link.href);
  if (!['http:', 'https:'].includes(url.protocol)) return;
  event.preventDefault();
  window.open(url.href, '_blank', link.relList.contains('noreferrer') ? 'noreferrer' : 'noopener');
});
