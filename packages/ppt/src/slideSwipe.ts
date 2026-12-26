import { listenForHorizontalSwipe } from '../../../shared/navigation/horizontalSwipe';

function editorSurface(target: EventTarget | null) {
  // The viewer handles gestures during a slide show. In edit mode, objects and tools own their drags.
  if (!(target instanceof Element) || !target.matches('.pptxv-viewport, .pptxv-stage-wrap, .pptxv-stage')) {
    return null;
  }
  const viewport = target.closest('.pptxv-editable:not(.pptxv-presenting) .pptxv-viewport');
  if (viewport?.querySelector('[data-inline-editor], [data-draw-tool]:not([data-draw-tool="select"])')) return null;
  return viewport;
}

export function listenForSlideSwipes(mode: 'preview' | 'editor', turn: (step: -1 | 1) => void) {
  return listenForHorizontalSwipe({
    surface(target) {
      const area = mode === 'preview' ? document.documentElement : editorSurface(target);
      // Keep horizontal panning available on enlarged slides, even at the scroll limits.
      return area && area.scrollWidth <= area.clientWidth + 1 ? area : null;
    },
    onLeft: () => turn(1),
    onRight: () => turn(-1),
  });
}
