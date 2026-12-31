import { listenForHorizontalSwipe } from '../../../shared/navigation/horizontalSwipe';

type Mode = 'preview' | 'editor';
type Turn = (step: -1 | 1) => void;
interface WheelGesture {
  time: number;
  step: -1 | 1;
  distance: number;
  action?: 'scroll' | 'turn';
}

const wheelGapMs = 150;
const wheelThresholdPx = 32;
const wheelControls = 'input, textarea, select, button, [contenteditable=true], [data-pptx-media-bar], video, audio';

function slideSurface(mode: Mode, target: EventTarget | null) {
  if (mode === 'preview') return document.documentElement;
  if (!(target instanceof Element)) return null;
  // The viewer owns slide shows, inline editing and drawing gestures.
  const viewport = target.closest('.pptxv-editable:not(.pptxv-presenting) .pptxv-viewport');
  if (viewport?.querySelector('[data-inline-editor], [data-draw-tool]:not([data-draw-tool="select"])')) return null;
  return viewport;
}

function verticalWheel(event: WheelEvent) {
  if (event.defaultPrevented || event.buttons || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) {
    return false;
  }
  if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return false;
  return !(event.target instanceof Element && event.target.closest(wheelControls));
}

function canScroll(area: Element, step: -1 | 1) {
  const remaining = step > 0 ? area.scrollHeight - area.clientHeight - area.scrollTop : area.scrollTop;
  return remaining > 1;
}

function wheelHandler(mode: Mode, turn: Turn) {
  let gesture: WheelGesture | undefined;
  return (event: WheelEvent) => {
    if (!verticalWheel(event)) return;
    const area = slideSurface(mode, event.target);
    if (!area) return;
    const step = event.deltaY > 0 ? 1 : -1;
    if (step !== gesture?.step || event.timeStamp - gesture.time > wheelGapMs) {
      gesture = { step, time: event.timeStamp, distance: 0 };
    }
    gesture.time = event.timeStamp;
    // Keep momentum with the original action, even after reaching an edge or rendering a new slide.
    if (gesture.action !== 'turn' && canScroll(area, step)) {
      gesture.action = 'scroll';
      return;
    }
    event.preventDefault();
    if (gesture.action) return;
    gesture.distance += Math.abs(event.deltaY);
    if (event.deltaMode === WheelEvent.DOM_DELTA_PIXEL && gesture.distance < wheelThresholdPx) return;
    gesture.action = 'turn';
    turn(step);
  };
}

export function listenForSlideNavigation(mode: Mode, turn: Turn) {
  const wheel = wheelHandler(mode, turn);
  document.addEventListener('wheel', wheel, { passive: false });
  const stopSwipes = listenForHorizontalSwipe({
    surface(target) {
      // Only the background can start a swipe. Dragging objects in the editor moves them.
      if (mode === 'editor' && !(target instanceof Element &&
        target.matches('.pptxv-viewport, .pptxv-stage-wrap, .pptxv-stage'))) return null;
      const area = slideSurface(mode, target);
      // Keep horizontal panning available on enlarged slides, even at the scroll limits.
      return area && area.scrollWidth <= area.clientWidth + 1 ? area : null;
    },
    onLeft: () => turn(1),
    onRight: () => turn(-1),
  });
  return () => {
    document.removeEventListener('wheel', wheel);
    stopSwipes();
  };
}
