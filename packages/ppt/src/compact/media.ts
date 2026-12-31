// Authoring controls normally live inside the scaled slide, under its resize handles.
// Move just their contents so the viewer can still find and dispose the original bar.
export function dockMediaControls(host: Element, positionLabel: string, unavailable: string) {
  const original = host.querySelector<HTMLElement>('[data-pptx-media-bar]');
  const body = original?.firstElementChild;
  const media = host.querySelector<HTMLMediaElement>('video, audio');
  const seek = body?.querySelector('input');
  const mute = body?.querySelector('button:last-child');
  if (!original || !body || !media || !seek || !mute) return;
  host.classList.add('presentation-media-selected');
  seek.setAttribute('aria-label', positionLabel);
  const dock = document.createElement('div');
  dock.className = 'presentation-media-controls';
  const notice = document.createElement('span');
  notice.setAttribute('role', 'status');
  notice.textContent = unavailable;
  dock.append(notice);
  const sync = () => {
    const { currentTime, duration, muted, volume, paused } = media;
    const ready = Number.isFinite(duration) && duration > 0;
    seek.disabled = !ready;
    if (!seek.matches(':active')) seek.value = ready ? String(Math.round(currentTime / duration * 1000)) : '0';
    seek.style.setProperty('--progress', Number(seek.value) / 10 + '%');
    notice.hidden = !media.error;
    dock.classList.toggle('is-playing', !paused);
    mute.setAttribute('aria-pressed', String(muted || volume === 0));
  };
  for (const type of ['play', 'pause', 'volumechange', 'timeupdate', 'durationchange', 'error']) {
    media.addEventListener(type, sync);
  }
  seek.addEventListener('input', sync);
  sync();
  for (const type of ['pointerdown', 'mousedown', 'click', 'dblclick', 'contextmenu']) {
    dock.addEventListener(type, event => event.stopPropagation());
  }
  // The node returned by the renderer enters the stage after this call.
  requestAnimationFrame(() => {
    const bar = host.closest('.pptxv')?.querySelector<HTMLElement>('pptx-ui-mobile-bar');
    if (!host.isConnected || !bar) return;
    const size = new ResizeObserver(() => {
      if (!host.isConnected) {
        size.disconnect();
        dock.remove();
      } else if (bar.offsetHeight && !dock.isConnected) {
        dock.append(body);
        bar.before(dock);
      } else if (!bar.offsetHeight && dock.isConnected) {
        original.append(body);
        dock.remove();
      }
    });
    size.observe(host);
    size.observe(bar);
  });
}
