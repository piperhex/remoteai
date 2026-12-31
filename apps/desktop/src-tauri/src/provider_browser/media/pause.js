// Each frame can access its own players, including when the parent is a different origin.
(() => {
  const pause = 'remoteai:pause-browser-media';
  const allow = 'remoteai:allow-browser-media';
  const ready = 'remoteai:browser-media-ready';
  let current = allow;
  const stop = event => {
    if (event.target instanceof HTMLMediaElement) event.target.pause();
  };
  function change(action) {
    if (action === pause) {
      document.addEventListener('play', stop, true);
      document.querySelectorAll('video, audio').forEach(player => player.pause());
    } else if (action === allow) {
      document.removeEventListener('play', stop, true);
    } else return;
    current = action;
    for (let i = 0; i < frames.length; i++) frames[i].postMessage(action, '*');
  }
  window.addEventListener('message', ({ isTrusted, source, data }) => {
    if (!isTrusted || !source) return;
    if (data === ready && source !== window && source.parent === window) {
      source.postMessage(current, '*');
    } else if (window !== top && source === parent) {
      change(data);
    }
  });
  if (window === top) {
    window.addEventListener(pause, () => change(pause));
    window.addEventListener(allow, () => change(allow));
  } else {
    // A newly created or navigated child missed the earlier broadcast. Ask before load,
    // including for nested, cross-origin players whose documents the parent cannot inspect.
    const sync = () => parent.postMessage(ready, '*');
    sync();
    window.addEventListener('pageshow', event => { if (event.persisted) sync(); });
  }
})();
