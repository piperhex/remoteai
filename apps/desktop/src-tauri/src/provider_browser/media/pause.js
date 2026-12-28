// Each frame can access its own players, including when the parent is a different origin.
(() => {
  const pause = 'remoteai:pause-browser-media';
  const allow = 'remoteai:allow-browser-media';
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
    for (let i = 0; i < frames.length; i++) frames[i].postMessage(action, '*');
  }
  if (window === top) {
    window.addEventListener(pause, () => change(pause));
    window.addEventListener(allow, () => change(allow));
  } else {
    window.addEventListener('message', message => {
      if (message.source === parent) change(message.data);
    });
  }
})();
