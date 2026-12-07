(() => {
  if (window !== top || !window.chrome?.webview) return;
  const send = window.chrome.webview.postMessage.bind(window.chrome.webview);
  const key = '__GESTURE_KEY__';
  const stringify = JSON.stringify;
  let touch, timer;
  const cancel = () => { clearTimeout(timer); touch = undefined; };
  window.addEventListener('touchstart', event => {
    cancel();
    if (!event.isTrusted || event.touches.length !== 1) return;
    const { clientX: x, clientY: y } = event.touches[0];
    touch = { x, y };
    timer = setTimeout(() => {
      if (touch && !document.hidden && document.hasFocus()) send(stringify({ __proto__: null, key, x, y }));
      cancel();
    }, 700);
  }, { capture: true, passive: true });
  window.addEventListener('touchmove', event => {
    if (touch && (!event.touches.length ||
      Math.hypot(event.touches[0].clientX - touch.x, event.touches[0].clientY - touch.y) > 8)) cancel();
  }, { capture: true, passive: true });
  // Prefer the platform menu when WebView2 already provides one for this target.
  for (const name of ['touchend', 'touchcancel', 'contextmenu', 'scroll', 'pagehide']) {
    window.addEventListener(name, cancel, true);
  }
})();
